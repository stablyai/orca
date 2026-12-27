import importlib.util
import os
import signal
import subprocess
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
    repository.Atspi = types.SimpleNamespace(init=lambda: 0, set_timeout=lambda *_: None)
    repository.Gdk = types.SimpleNamespace()
    repository.GdkPixbuf = types.SimpleNamespace()
    gi.repository = repository
    sys.modules["gi"] = gi
    sys.modules["gi.repository"] = repository

    path = Path(__file__).with_name("runtime.py")
    spec = importlib.util.spec_from_file_location("orca_linux_runtime_keyboard_test", path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


runtime = load_runtime()


class RuntimeKeyboardTest(unittest.TestCase):
    def test_hotkey_spec_parsing_handles_plus_spaces_and_invalid_tokens(self):
        self.assertEqual(runtime.parse_hotkey_spec("+"), ("plus", False, "+"))
        self.assertEqual(runtime.parse_hotkey_spec(" + "), ("plus", False, "+"))
        self.assertEqual(runtime.parse_hotkey_spec("CmdOrCtrl + A"), ("ctrl+a", True, "A"))
        self.assertEqual(runtime.parse_hotkey_spec("cmd + c"), ("super+c", True, "c"))
        self.assertEqual(runtime.parse_hotkey_spec("ctrl++"), ("ctrl+plus", True, "+"))
        self.assertEqual(runtime.parse_hotkey_spec("ctrl+shift++"), ("ctrl+shift+plus", True, "+"))
        self.assertEqual(runtime.parse_hotkey_spec("shift + +"), ("shift+plus", True, "+"))
        self.assertEqual(runtime.parse_hotkey_spec("CmdOrCtrl+,"), ("ctrl+comma", True, ","))
        self.assertEqual(runtime.parse_hotkey_spec("ctrl+shift+/"), ("ctrl+shift+slash", True, "/"))
        self.assertEqual(runtime.parse_hotkey_spec(" space "), ("space", False, "space"))
        self.assertEqual(runtime.key_name(" + "), "+")
        self.assertEqual(runtime.key_name(" space "), "space")
        self.assertEqual(runtime.key_name("\u0085XF86PowerOff\u0085"), "\u0085XF86PowerOff\u0085")
        self.assertEqual(runtime.parse_hotkey_spec("ctrl+\u0085q"), ("ctrl+\u0085q", True, "\u0085q"))

        for invalid in ("", "   ", "++", "+++", "+ +", "ctrl+", "ctrl + ", "+a", "ctrl++a", "a+b", "a++", "ctrl+shift"):
            with self.subTest(spec=invalid):
                with self.assertRaises(RuntimeError):
                    runtime.parse_hotkey_spec(invalid)

    @unittest.skipIf(sys.platform == "win32", "the Linux bridge uses POSIX termination")
    def test_termination_stops_the_typing_child(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            child_pid = root / "child.pid"
            stand_in = root / "xdotool"
            stand_in.write_text(
                f"#!{sys.executable}\n"
                "import os, time\n"
                "from pathlib import Path\n"
                f"pid_file = Path({str(child_pid)!r})\n"
                "pending = pid_file.with_suffix('.tmp')\n"
                "pending.write_text(str(os.getpid()))\n"
                "pending.replace(pid_file)\n"
                "time.sleep(60)\n"
            )
            stand_in.chmod(0o700)
            operation = root / "operation.json"
            operation.write_text("{}")
            source = (
                "import sys, contextlib\n"
                f"sys.path.insert(0, {str(Path(__file__).parent)!r})\n"
                "from runtime_keyboard_test import runtime\n"
                f"runtime.shutil.which = lambda _: {str(stand_in)!r}\n"
                "runtime.temporary_x11_keymap = lambda *_: contextlib.nullcontext(None)\n"
                "runtime.run_operation = lambda _: runtime.type_text('Hello')\n"
                f"sys.argv = ['runtime.py', {str(operation)!r}]\n"
                "runtime.main()\n"
            )
            parent = subprocess.Popen([sys.executable, "-c", source], start_new_session=True,
                                      env={**os.environ, "XDG_SESSION_TYPE": "x11",
                                           "XDG_RUNTIME_DIR": directory, "DBUS_SESSION_BUS_ADDRESS": "test"})
            pid = None
            try:
                deadline = time.monotonic() + 5
                while not child_pid.exists() and time.monotonic() < deadline:
                    time.sleep(0.01)
                self.assertTrue(child_pid.exists(), "typing stand-in did not start")
                pid = int(child_pid.read_text())
                parent.send_signal(signal.SIGTERM)
                parent.wait(timeout=3)
                with self.assertRaises(ProcessLookupError):
                    os.kill(pid, 0)
            finally:
                if parent.poll() is None:
                    parent.kill()
                parent.wait(timeout=3)
                if pid is not None:
                    try:
                        os.kill(pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass





if __name__ == "__main__":
    unittest.main()
