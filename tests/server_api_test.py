"""Run against an isolated local Uvicorn process; requires server requirements."""
import csv
import io
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen


class LearningApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.data = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.data.cleanup)
        with socket.socket() as listener:
            listener.bind(('127.0.0.1', 0))
            port = listener.getsockname()[1]
        cls.base = f'http://127.0.0.1:{port}/learning-api'
        root = Path(__file__).resolve().parents[1]
        cls.process = subprocess.Popen(
            [sys.executable, '-m', 'uvicorn', 'main:app', '--app-dir',
             str(root / 'server/learning-api'), '--host', '127.0.0.1', '--port', str(port)],
            env={**os.environ, 'DATA_DIR': cls.data.name, 'ADMIN_TOKEN': 'fixture-token'},
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        cls.addClassCleanup(cls.stop_server)
        for _ in range(100):
            if cls.process.poll() is not None:
                raise RuntimeError('Uvicorn exited; install server/learning-api/requirements.txt first')
            try:
                with urlopen(cls.base + '/health', timeout=1) as response:
                    if response.status == 200:
                        return
            except URLError:
                time.sleep(0.05)
        raise RuntimeError('Local API did not become ready')

    @classmethod
    def stop_server(cls):
        cls.process.terminate()
        try:
            cls.process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            cls.process.kill()
            cls.process.wait()

    def request(self, path, payload=None, token=None):
        headers = {'Content-Type': 'application/json'}
        if token:
            headers['X-Admin-Token'] = token
        request = Request(self.base + path, headers=headers,
                          data=json.dumps(payload).encode() if payload is not None else None)
        return urlopen(request, timeout=5)

    def test_events_stats_export_and_invalid_requests(self):
        with self.assertRaises(HTTPError) as denied:
            self.request('/stats')
        self.assertEqual(denied.exception.code, 401)
        with self.assertRaises(HTTPError) as invalid:
            self.request('/events', {'event_type': 'unknown', 'session_id': 'fixture'})
        self.assertEqual(invalid.exception.code, 422)
        for event_type in ('visit', 'answer'):
            with self.request('/events', {
                'event_type': event_type, 'session_id': 'fixture',
                'student_name': '=fixture', 'level_id': 1, 'correct': True,
            }) as response:
                self.assertEqual(json.load(response), {'status': 'ok'})
        with self.request('/stats', token='fixture-token') as response:
            stats = json.load(response)
        self.assertEqual(stats['summary']['sessions'], 1)
        self.assertEqual(stats['summary']['visits'], 1)
        self.assertEqual(stats['summary']['answers'], 1)
        self.assertEqual(stats['summary']['correct_answers'], 1)
        with self.request('/export.csv', token='fixture-token') as response:
            rows = list(csv.DictReader(io.StringIO(response.read().decode())))
        self.assertEqual(len(rows), 2)
        self.assertTrue(all(row['student_name'] == "'=fixture" for row in rows))


if __name__ == '__main__':
    unittest.main()
