import importlib.util
import shutil
import sys
import tempfile
import time
import types
import unittest
from pathlib import Path


def load_runtime():
    gi = types.ModuleType("gi")
    repository = types.ModuleType("gi.repository")
    gi.require_version = lambda *_: None
    repository.Atspi = types.SimpleNamespace()
    repository.Gdk = types.SimpleNamespace()
    repository.GdkPixbuf = types.SimpleNamespace()
    gi.repository = repository
    sys.modules["gi"] = gi
    sys.modules["gi.repository"] = repository

    path = Path(__file__).with_name("runtime.py")
    spec = importlib.util.spec_from_file_location("orca_linux_runtime_test", path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


runtime = load_runtime()


class SupplementaryTextCheckTest(unittest.TestCase):
    def assert_matches_legacy(self, text):
        expected = any(ord(char) > 0xFFFF for char in text)
        self.assertEqual(runtime.has_supplementary_character(text), expected)

    def test_matches_legacy_across_size_and_unicode_boundaries(self):
        texts = [
            "",
            "ascii" * 20_000,
            "Ω" * 255,
            "Ω" * 256,
            "😀" + "a" * 255,
            "a" * 127 + "😀" + "a" * 128,
            "a" * 128 + "😀" + "a" * 127,
            "a" * 65_535 + "😀",
            "Ω" * 1_048_576,
            "a" * 1_048_576 + "😀",
            "a" * 1_048_576 + "Ω",
            "\ud800",
            "\udfff",
            "\ud800\udfff",
        ]
        for text in texts:
            with self.subTest(length=len(text), last=repr(text[-1:])):
                self.assert_matches_legacy(text)

@unittest.skipIf(sys.platform == "win32", "the Linux bridge reads portal files with POSIX flags")
class PortalFileTest(unittest.TestCase):
    def setUp(self):
        self.directory = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.directory)
        self.file = self.directory / "Screenshot 1.png"
        self.file.write_bytes(b"png")

    def test_reads_and_removes_only_a_new_file_the_portal_named(self):
        uri = self.file.as_uri()
        self.assertEqual(runtime.take_portal_file(uri, time.time()), b"png")
        self.assertFalse(self.file.exists())

        self.file.write_bytes(b"png")
        with self.assertRaises(ValueError):
            runtime.take_portal_file(uri, time.time() + 60)
        self.assertTrue(self.file.exists())

        link = self.directory / "link.png"
        link.symlink_to(self.file)
        with self.assertRaises(OSError):
            runtime.take_portal_file(link.as_uri(), time.time())
        self.assertTrue(link.is_symlink() and self.file.exists())


if __name__ == "__main__":
    unittest.main()
