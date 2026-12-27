import importlib.util
import sys
import types
import unittest
from pathlib import Path
from unittest.mock import patch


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
    spec = importlib.util.spec_from_file_location("orca_linux_runtime_app_match_test", path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


runtime = load_runtime()


def node(name, pid=0, windows=()):
    return types.SimpleNamespace(name=name, pid=pid, windows=[node(title) for title in windows])


class AppMatchTest(unittest.TestCase):
    # An agent types and clicks in the app this returns, so a title that mentions another app must not win.
    def test_an_app_name_beats_a_window_title_that_mentions_it(self):
        service = node("budget-sync", 5)
        browser = node("Example Browser", 10, ["Notes release - Example Browser", "Old budget copy", "Player"])
        notes_gtk = node("python3", 20)
        notes = node("Notes", 20, ["shopping list"])
        sheets = node("Sheets", 30, ["Budget"])
        player = node("Player", 40)
        apps = [service, browser, notes_gtk, notes, sheets, player]

        with patch.multiple(
            runtime,
            desktop_root=lambda: None,
            children=lambda _root: enumerate(apps),
            desktop_apps=lambda _read=None: iter(apps),
            name_of=lambda item, _read=None: item.name,
            pid_of=lambda item: item.pid,
            windows_for=lambda app, _read=None: list(enumerate(app.windows)),
        ):
            self.assertIs(runtime.find_app("notes"), notes)
            self.assertIs(runtime.find_app("budget"), sheets)
            self.assertIs(runtime.find_app("notes release"), browser)
            # Its last window closed: an error is safe, the browser is not.
            self.assertIs(runtime.find_app("player"), player)
            self.assertIs(runtime.find_app("pid:10"), browser)
            with self.assertRaises(RuntimeError):
                runtime.find_app("pid:99")
            # An action stays on the app its snapshot showed, and never moves to another one.
            self.assertIs(runtime.find_app("notes", 10), browser)
            with self.assertRaisesRegex(RuntimeError, "windowStale"):
                runtime.find_app("notes", 99)
            self.assertIs(runtime.find_app("notes", 20), notes)


if __name__ == "__main__":
    unittest.main()
