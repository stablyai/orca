import os
import select
import subprocess
import sys
import tempfile
import unittest

from protocol_test import CHAT_ARGS, CHAT_FORMATS, CHAT_INPUT, DataControlServer

BINARY = os.path.abspath(sys.argv.pop(1))


class X11PublisherTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.directory = tempfile.TemporaryDirectory(prefix="orca-clipboard-x11-")
        reader, writer = os.pipe()
        cls.display = subprocess.Popen(
            ["Xvfb", "-displayfd", str(writer), "-screen", "0", "640x480x24", "-nolisten", "tcp"],
            pass_fds=[writer], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        os.close(writer)
        try:
            if not select.select([reader], [], [], 5)[0]:
                raise RuntimeError("Private X server did not start")
            # Xvfb writes the line break separately and exits if this pipe closes before it.
            number = b""
            while not number.endswith(b"\n"):
                chunk = os.read(reader, 32)
                if not chunk:
                    raise RuntimeError("Private X server did not start")
                number += chunk
            number = number.decode().strip()
            if not number.isdecimal():
                raise RuntimeError("Invalid private display number")
            cls.env = {**os.environ, "DISPLAY": ":" + number, "GDK_BACKEND": "wayland",
                       "XAUTHORITY": os.path.join(cls.directory.name, "unused-authority"),
                       "ORCA_BACKGROUND_LAUNCH": "1"}
        except BaseException:
            cls.tearDownClass()
            raise
        finally:
            os.close(reader)

    @classmethod
    def tearDownClass(cls):
        cls.display.terminate()
        cls.display.wait(timeout=5)
        cls.directory.cleanup()

    def copy(self, text, args=()):
        with DataControlServer(None) as server:
            result = subprocess.run([BINARY, *args], input=text, capture_output=True,
                                    env={**server.environment(), **self.env,
                                         "XDG_RUNTIME_DIR": server.directory.name,
                                         "WAYLAND_DISPLAY": "wayland-test"}, timeout=5)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertTrue(server.disconnected.wait(1))

    def read(self, target="UTF8_STRING"):
        result = subprocess.run(["xclip", "-selection", "clipboard", "-out", "-target", target],
                                capture_output=True, env=self.env, timeout=5)
        self.assertEqual(result.returncode, 0, result.stderr)
        return result.stdout

    def test_chat_selection_serves_separate_targets_and_can_be_replaced(self):
        self.copy(CHAT_INPUT, CHAT_ARGS)
        for mime, expected in CHAT_FORMATS.items():
            self.assertEqual(self.read(mime), expected)
        self.copy(b"next copy")
        self.assertEqual(self.read(), b"next copy")
        self.assertNotIn(b"text/uri-list", self.read("TARGETS"))

    def test_preserves_empty_unicode_crlf_and_large_incremental_transfers(self):
        for text in (b"", "遥か\r\n雪\n".encode(), b"before\0after", b"x" * (16 * 1024 * 1024)):
            with self.subTest(length=len(text)):
                self.copy(text)
                self.assertEqual(self.read(), text)
        self.assertEqual(self.read(), b"x" * (16 * 1024 * 1024))



if __name__ == "__main__":
    unittest.main()
