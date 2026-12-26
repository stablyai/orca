import importlib.util
import shutil
import sys
import tempfile
import time
import types
import unittest
from itertools import chain, repeat
from pathlib import Path
from unittest.mock import Mock


def load_runtime():
    gi = types.ModuleType("gi")
    repository = types.ModuleType("gi.repository")
    gi.require_version = lambda *_: None
    repository.Atspi = types.SimpleNamespace(
        StateType=types.SimpleNamespace(FOCUSED="focused", SELECTED="selected", PROTECTED="protected"),
        Text=types.SimpleNamespace(
            get_character_count=lambda iface: len(iface.value),
            get_text_selections=lambda iface: iface.selections,
            get_text=lambda iface, start, end: iface.read(start, end),
        ),
    )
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


def node(role, name, *children, focused=False):
    return types.SimpleNamespace(
        get_role_name=lambda: role,
        get_name=lambda: name,
        get_child_count=lambda: len(children),
        get_child_at_index=children.__getitem__,
        get_state_set=lambda: types.SimpleNamespace(contains=lambda state: focused and state == "focused"),
        get_accessible_id=lambda: "",
        get_toolkit_name=lambda: "test",
        get_action_iface=lambda: None,
        get_n_actions=lambda: 0,
        is_text=lambda: role == "text",
        get_value_iface=lambda: None,
    )


def text_field():
    field = node("text", "Input")
    field.get_accessible_id = lambda: "field-id"
    field.value = "example"
    field.read = lambda start, end: field.value[start:end]
    field.get_text_iface = lambda: field
    return field


class SnapshotTest(unittest.TestCase):
    def test_focused_container_keeps_summary_and_uses_first_focused_text_selection(self):
        field = node("text", "Input", focused=True)
        field.get_text_iface = lambda: types.SimpleNamespace(
            selections=[types.SimpleNamespace(start_offset=1, end_offset=4)],
            read=lambda start, end: "abcde"[start:end],
        )
        root = node("panel", "Editor", field, focused=True)
        self.assertEqual(runtime.focus_and_selection(root), ("panel Editor", "bcd"))

    def test_focus_survives_missing_or_stale_selection(self):
        def stale(start, end):
            raise RuntimeError("text node disappeared")

        root = node("panel", "Editor", focused=True)
        self.assertEqual(runtime.focus_and_selection(root), ("panel Editor", None))
        field = node("text", "Input", focused=True)
        text = types.SimpleNamespace(selections=[], read=stale)
        field.get_text_iface = lambda: text
        self.assertEqual(runtime.focus_and_selection(field), ("text Input", None))
        text.selections.append(types.SimpleNamespace(start_offset=0, end_offset=1))
        self.assertEqual(runtime.focus_and_selection(field), ("text Input", None))

    def test_sensitive_attributes_and_protected_state_redact_values(self):
        field = node("text", "Input")
        protected = types.SimpleNamespace(contains=lambda state: state == "protected")
        self.assertFalse(runtime.is_secure_node(field, name="spinning"))
        for attributes in (
            dict(role="password"),
            dict(name="Verification code"),
            dict(automation_id="pin"),
            dict(state_set=protected),
        ):
            with self.subTest(attributes=attributes):
                self.assertEqual(runtime.string_value(field, **attributes), "[redacted]")

    def test_redaction_rechecks_empty_and_failed_attributes(self):
        field = node("text", "Input")
        field.get_accessible_id = lambda: "secret"
        self.assertTrue(runtime.is_secure_node(field, automation_id=""))
        field.get_accessible_id = lambda: ""
        names = iter([None, "Password"])

        def read_name():
            name = next(names)
            if name is None:
                raise RuntimeError("temporarily unavailable")
            return name

        field.get_name = read_name
        self.assertEqual(runtime.record(field, 0, [])["value"], "[redacted]")

    def test_record_rechecks_nonempty_metadata_before_reading_text(self):
        protected = types.SimpleNamespace(contains=lambda state: state == "protected")
        for getter, sensitive in (
            ("get_name", "Verification code"),
            ("get_role_name", "password text"),
            ("get_accessible_id", "pin"),
            ("get_state_set", protected),
        ):
            with self.subTest(getter=getter):
                field = text_field()
                initial = getattr(field, getter)()
                setattr(field, getter, chain([initial], repeat(sensitive)).__next__)
                records, lines, _ = runtime.render_accessibility_tree(field, [])
                self.assertEqual(records[0]["value"], "[redacted]")
                self.assertNotIn(field.value, lines[0])

    def test_record_rechecks_after_the_last_metadata_read(self):
        field = text_field()

        def toolkit_name():
            field.get_name = lambda: "Password"
            return "test"

        field.get_toolkit_name = toolkit_name
        self.assertEqual(runtime.record(field, 0, [])["value"], "[redacted]")

    def test_snippet_redacts_a_relabelled_field_and_keeps_ordinary_text(self):
        field = text_field()
        row = node("row", "", field)
        records, lines, _ = runtime.render_accessibility_tree(row, [])
        self.assertEqual(records[1]["value"], "example")
        self.assertEqual(lines[0], "0 row, Text: Input example")

        field.get_name = chain(["Input"], repeat("Passcode")).__next__
        records, lines, _ = runtime.render_accessibility_tree(row, [])
        self.assertEqual(records[1]["value"], "[redacted]")
        self.assertEqual(lines[0], "0 row, Text: Input [redacted]")
        self.assertNotIn(field.value, "\n".join(lines))

    def test_row_includes_depth_limit_and_later_sibling_without_descending_into_link(self):
        link = node("link", "Edge", node("label", "Inside"))
        sibling = node("label", "Next")
        # Rows use text_snippets' default max_depth=3, independent of the full tree's MAX_DEPTH.
        shallow = node("row", "", node("image", "", link), sibling)
        _, shallow_lines, _ = runtime.render_accessibility_tree(shallow, [])
        self.assertEqual(shallow_lines[0], "0 row, Text: Edge Inside Next")

        # At the limit the snippet includes the link without enumerating its children.
        link.get_child_count = Mock(wraps=link.get_child_count)
        link.get_child_at_index = Mock(wraps=link.get_child_at_index)
        branch = node("image", "", link, node("image", "", node("label", "Deeper")))
        row = node("row", "", node("image", "", branch), sibling)
        records, lines, _ = runtime.render_accessibility_tree(row, [])
        self.assertEqual(lines[0], "0 row, Text: Edge Next")
        link.get_child_count.assert_not_called()
        link.get_child_at_index.assert_not_called()
        self.assertIn("Deeper", [item["name"] for item in records])

    def test_actions_distinguish_absent_interface_from_failed_probe(self):
        def unavailable():
            raise RuntimeError("interface probe unavailable")

        item = types.SimpleNamespace(get_action_iface=lambda: None, get_n_actions=Mock(return_value=0))
        self.assertEqual(runtime.action_labels(item), [])
        item.get_n_actions.assert_not_called()

        item.get_action_iface = unavailable
        item.get_n_actions.return_value = 2
        item.get_action_name = ("click", "").__getitem__
        item.get_action_description = Mock(side_effect=("unused", "show details").__getitem__)
        self.assertEqual(runtime.action_labels(item), ["click", "show details"])
        item.get_action_description.assert_called_once_with(1)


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
