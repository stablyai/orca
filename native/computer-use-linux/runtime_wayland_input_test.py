from contextlib import contextmanager
import ctypes
import importlib.util
import os
import select
import stat
import sys
import tempfile
import threading
import time
import types
import unittest
from pathlib import Path
from unittest import mock


class FakeVariant:
    def __init__(self, sig, value):
        self.sig = sig
        self.value = value

    def unpack(self):
        return self.value


class FakeFdList:
    def __init__(self, fds):
        self._fds = list(fds)

    def steal_fds(self):
        fds, self._fds = self._fds, []
        return fds


def load_runtime():
    gi = types.ModuleType("gi")
    repository = types.ModuleType("gi.repository")
    gi.require_version = lambda *_: None
    repository.Atspi = types.SimpleNamespace(
        init=lambda: 0,
        set_timeout=lambda *_: None,
        StateType=types.SimpleNamespace(ACTIVE=1, EDITABLE=2, FOCUSED=3, SHOWING=4, MULTI_LINE=5),
        CoordType=types.SimpleNamespace(SCREEN=0, WINDOW=1),
    )
    repository.Gdk = types.SimpleNamespace()
    repository.GdkPixbuf = types.SimpleNamespace()
    repository.Gio = types.SimpleNamespace(
        DBusCallFlags=types.SimpleNamespace(NONE=0),
        DBusSignalFlags=types.SimpleNamespace(NONE=0),
    )
    repository.GLib = types.SimpleNamespace(
        Variant=FakeVariant,
        VariantType=types.SimpleNamespace(new=lambda sig: sig),
    )
    gi.repository = repository
    sys.modules["gi"] = gi
    sys.modules["gi.repository"] = repository

    path = Path(__file__).with_name("runtime.py")
    spec = importlib.util.spec_from_file_location("orca_linux_runtime_wayland_input_test", path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


runtime = load_runtime()


def load_libeis():
    try:
        lib = ctypes.CDLL("libeis.so.1")
    except OSError:
        return None
    p, u32, i32, cbool = ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int32, ctypes.c_bool
    sigs = (
        ("eis_new", p, [p]),
        ("eis_unref", None, [p]),
        ("eis_setup_backend_fd", ctypes.c_int, [p]),
        ("eis_backend_fd_add_client", ctypes.c_int, [p]),
        ("eis_get_fd", ctypes.c_int, [p]),
        ("eis_dispatch", None, [p]),
        ("eis_get_event", p, [p]),
        ("eis_event_get_type", ctypes.c_int, [p]),
        ("eis_event_unref", None, [p]),
        ("eis_event_get_client", p, [p]),
        ("eis_event_get_seat", p, [p]),
        ("eis_event_seat_has_capability", cbool, [p, ctypes.c_int]),
        ("eis_event_keyboard_get_key", u32, [p]),
        ("eis_event_keyboard_get_key_is_press", cbool, [p]),
        ("eis_event_button_get_button", u32, [p]),
        ("eis_event_button_get_is_press", cbool, [p]),
        ("eis_event_pointer_get_absolute_x", ctypes.c_double, [p]),
        ("eis_event_pointer_get_absolute_y", ctypes.c_double, [p]),
        ("eis_event_scroll_get_discrete_dx", i32, [p]),
        ("eis_event_scroll_get_discrete_dy", i32, [p]),
        ("eis_client_connect", None, [p]),
        ("eis_client_new_seat", p, [p, ctypes.c_char_p]),
        ("eis_seat_configure_capability", None, [p, ctypes.c_int]),
        ("eis_seat_add", None, [p]),
        ("eis_seat_new_device", p, [p]),
        ("eis_seat_unref", None, [p]),
        ("eis_device_configure_name", None, [p, ctypes.c_char_p]),
        ("eis_device_configure_capability", None, [p, ctypes.c_int]),
        ("eis_device_new_region", p, [p]),
        ("eis_device_new_keymap", p, [p, ctypes.c_int, ctypes.c_int, ctypes.c_size_t]),
        ("eis_keymap_add", None, [p]),
        ("eis_keymap_unref", None, [p]),
        ("eis_device_add", None, [p]),
        ("eis_device_resume", None, [p]),
        ("eis_device_unref", None, [p]),
        ("eis_region_set_offset", None, [p, u32, u32]),
        ("eis_region_set_size", None, [p, u32, u32]),
        ("eis_region_add", None, [p]),
        ("eis_region_unref", None, [p]),
    )
    for name, restype, argtypes in sigs:
        fn = getattr(lib, name)
        fn.restype = restype
        fn.argtypes = argtypes
    return lib


class XkbRuleNames(ctypes.Structure):
    _fields_ = [
        ("rules", ctypes.c_char_p),
        ("model", ctypes.c_char_p),
        ("layout", ctypes.c_char_p),
        ("variant", ctypes.c_char_p),
        ("options", ctypes.c_char_p),
    ]


def build_xkb_keymap_bytes(layout="us"):
    try:
        lib = ctypes.CDLL("libxkbcommon.so.0")
    except OSError:
        return None
    p = ctypes.c_void_p
    lib.xkb_context_new.restype, lib.xkb_context_new.argtypes = p, [ctypes.c_int]
    lib.xkb_context_unref.restype, lib.xkb_context_unref.argtypes = None, [p]
    lib.xkb_keymap_new_from_names.restype, lib.xkb_keymap_new_from_names.argtypes = p, [p, ctypes.POINTER(XkbRuleNames), ctypes.c_int]
    lib.xkb_keymap_get_as_string.restype, lib.xkb_keymap_get_as_string.argtypes = ctypes.c_char_p, [p, ctypes.c_int]
    lib.xkb_keymap_unref.restype, lib.xkb_keymap_unref.argtypes = None, [p]
    ctx = lib.xkb_context_new(0)
    if not ctx:
        return None
    keymap = None
    try:
        names = XkbRuleNames(None, None, layout.encode("ascii"), None, None)
        keymap = lib.xkb_keymap_new_from_names(ctx, ctypes.byref(names), 0)
        if not keymap:
            return None
        text = lib.xkb_keymap_get_as_string(keymap, runtime.XKB_KEYMAP_FORMAT_TEXT_V1)
        return text + b"\x00" if text else None
    finally:
        if keymap:
            lib.xkb_keymap_unref(keymap)
        lib.xkb_context_unref(ctx)


class FakePortalBus:
    def __init__(self, start_response=0, start_results=None, select_response=0, version=2, available=3, eis_fd=42):
        self.owner = ":1.99"
        self.version = version
        self.available = available
        self.start_response = start_response
        self.start_results = {} if start_results is None else dict(start_results)
        self.select_response = select_response
        self.eis_fd = eis_fd
        self.calls = []
        self.closed_requests = []
        self.closed_sessions = []
        self.request_timeouts = {}
        self._callback = None
        self._pending = []

    def get_unique_name(self):
        return ":1.1"

    def signal_subscribe(self, _sender, _iface, _member, _path, _arg0, _flags, callback):
        self._callback = callback
        return 7

    def signal_unsubscribe(self, _sub_id):
        self._callback = None

    def flush_responses(self):
        while self._pending and self._callback is not None:
            path, response, results = self._pending.pop(0)
            self._callback(self, self.owner, path, "org.freedesktop.portal.Request", "Response",
                           FakeVariant("(ua{sv})", (response, results)))

    def call_sync(self, service, path, iface, method, params, _reply_type, _flags, _timeout, _cancellable):
        self.calls.append((iface, method, params.value if params else None))
        if iface == "org.freedesktop.DBus" and method == "GetNameOwner":
            return FakeVariant("(s)", (self.owner,))
        if iface == "org.freedesktop.DBus" and method == "ListActivatableNames":
            return FakeVariant("(as)", ([service],))
        if iface == "org.freedesktop.DBus.Properties" and method == "GetAll":
            if params.value[0] == runtime.REMOTE_DESKTOP_INTERFACE:
                return FakeVariant("(a{sv})", ({"AvailableDeviceTypes": self.available, "version": self.version},))
            return FakeVariant("(a{sv})", ({},))
        if iface == runtime.REMOTE_DESKTOP_INTERFACE and method == "CreateSession":
            handle = "/org/freedesktop/portal/desktop/request/1_1/create"
            self._pending.append((handle, 0, {"session_handle": "/org/freedesktop/portal/desktop/session/1_1/s1"}))
            return FakeVariant("(o)", (handle,))
        if iface == runtime.REMOTE_DESKTOP_INTERFACE and method == "SelectDevices":
            handle = "/org/freedesktop/portal/desktop/request/1_1/select"
            self._pending.append((handle, self.select_response, {}))
            return FakeVariant("(o)", (handle,))
        if iface == runtime.REMOTE_DESKTOP_INTERFACE and method == "Start":
            handle = "/org/freedesktop/portal/desktop/request/1_1/start"
            self._pending.append((handle, self.start_response, self.start_results))
            return FakeVariant("(o)", (handle,))
        if iface == "org.freedesktop.portal.Request" and method == "Close":
            self.closed_requests.append(path)
            return FakeVariant("()", ())
        if iface == "org.freedesktop.portal.Session" and method == "Close":
            self.closed_sessions.append(path)
            return FakeVariant("()", ())
        raise AssertionError(f"unexpected D-Bus call: {iface}.{method}")

    def call_with_unix_fd_list_sync(self, _service, _path, iface, method, params, _reply_type, _flags, _timeout, _fd_list, _cancellable):
        self.calls.append((iface, method, params.value))
        return FakeVariant("(h)", (0,)), FakeFdList([self.eis_fd])


class WaylandRemoteDesktopTest(unittest.TestCase):
    def test_handshake_uses_read_only_portal_probe(self):
        with mock.patch.object(runtime, "wayland_session", return_value=True), \
             mock.patch.object(runtime, "wayland_screenshot_ready", return_value=False), \
             mock.patch.object(runtime, "wayland_remote_desktop_ready", side_effect=lambda dev: dev == runtime.REMOTE_DESKTOP_DEVICE_KEYBOARD), \
             mock.patch.object(runtime, "open_remote_desktop_eis_fd", side_effect=AssertionError("must not prompt")):
            caps = runtime.handshake_response()["supports"]["actions"]
        self.assertTrue(caps["hotkey"])
        self.assertFalse(caps["drag"])

    def test_refusal_message_does_not_require_x11_session(self):
        with mock.patch.object(runtime, "wayland_session", return_value=True):
            with self.assertRaises(RuntimeError) as ctx:
                runtime.refuse_wayland_input("hotkey")
        message = str(ctx.exception)
        self.assertIn("org.freedesktop.portal.RemoteDesktop", message)
        self.assertIn("libei", message)
        self.assertNotIn("an X11 session", message)

    def test_restore_token_storage_is_private_atomic_and_rejects_symlinks(self):
        with tempfile.TemporaryDirectory() as directory:
            token_path = os.path.join(directory, "state", "remote-desktop.token")
            runtime.save_remote_desktop_token("tok_abc123", token_path)
            self.assertEqual(runtime.load_remote_desktop_token(token_path), "tok_abc123")
            mode = stat.S_IMODE(os.stat(token_path).st_mode)
            dir_mode = stat.S_IMODE(os.stat(os.path.dirname(token_path)).st_mode)
            self.assertEqual(mode, 0o600)
            self.assertEqual(dir_mode, 0o700)

            # Control characters clear invalid tokens instead of storing them.
            runtime.save_remote_desktop_token("bad\ntoken", token_path)
            self.assertIsNone(runtime.load_remote_desktop_token(token_path))
            self.assertFalse(os.path.exists(token_path))

            real_file = Path(directory) / "real.token"
            real_file.write_text("secret", encoding="utf-8")
            link = Path(directory) / "link.token"
            link.symlink_to(real_file)
            self.assertIsNone(runtime.load_remote_desktop_token(str(link)))

    def test_open_portal_session_persists_rotated_restore_token_and_never_calls_screencast(self):
        with tempfile.TemporaryDirectory() as directory:
            token_path = os.path.join(directory, "remote-desktop.token")
            runtime.save_remote_desktop_token("old-token", token_path)
            bus = FakePortalBus(
                start_response=0,
                start_results={"devices": 3, "restore_token": "new-token"},
                available=7,
                eis_fd=77,
            )

            def fake_pump(done, _timeout):
                bus.flush_responses()
                return bool(done())

            with mock.patch.object(runtime, "pump_until", side_effect=fake_pump), \
                 mock.patch.object(runtime, "load_libei", return_value=object()):
                session_handle, eis_fd, granted = runtime.open_remote_desktop_eis_fd(
                    runtime.REMOTE_DESKTOP_DEVICE_KEYBOARD | runtime.REMOTE_DESKTOP_DEVICE_POINTER,
                    bus=bus,
                    token_path=token_path,
                )

            self.assertEqual(session_handle, "/org/freedesktop/portal/desktop/session/1_1/s1")
            self.assertEqual(eis_fd, 77)
            self.assertEqual(granted, 3)
            self.assertEqual(runtime.load_remote_desktop_token(token_path), "new-token")
            select_call = next(c for c in bus.calls if c[1] == "SelectDevices")
            opts = select_call[2][1]
            self.assertEqual(opts["persist_mode"].value, runtime.REMOTE_DESKTOP_PERSIST_UNTIL_REVOKED)
            self.assertEqual(opts["restore_token"].value, "old-token")
            self.assertFalse(any("ScreenCast" in iface for iface, _, _ in bus.calls))

    def test_declined_portal_clears_stale_token_and_closes_session(self):
        with tempfile.TemporaryDirectory() as directory:
            token_path = os.path.join(directory, "remote-desktop.token")
            runtime.save_remote_desktop_token("stale-token", token_path)
            bus = FakePortalBus(start_response=1, start_results={}, eis_fd=99)

            def fake_pump(done, _timeout):
                bus.flush_responses()
                return bool(done())

            with mock.patch.object(runtime, "pump_until", side_effect=fake_pump), \
                 mock.patch.object(runtime, "load_libei", return_value=object()):
                with self.assertRaises(RuntimeError) as ctx:
                    runtime.open_remote_desktop_eis_fd(
                        runtime.REMOTE_DESKTOP_DEVICE_KEYBOARD,
                        bus=bus,
                        token_path=token_path,
                    )

            self.assertTrue(str(ctx.exception).startswith("permission_denied:"))
            self.assertIsNone(runtime.load_remote_desktop_token(token_path))
            self.assertEqual(bus.closed_sessions, ["/org/freedesktop/portal/desktop/session/1_1/s1"])

    def test_evdev_mappings_cover_hotkeys_and_reject_unicode_typing(self):
        self.assertEqual(runtime.evdev_hotkey_sequence("CmdOrCtrl+F"), ([29], 33))
        self.assertEqual(runtime.evdev_hotkey_sequence("ctrl++"), ([29, 42], 13))
        self.assertEqual(runtime.evdev_hotkey_sequence("shift+Return"), ([42], 28))
        self.assertEqual(runtime.evdev_ascii_events("Ab!"), [(30, True), (48, False), (2, True)])
        with self.assertRaises(RuntimeError):
            runtime.evdev_ascii_events("你好")

    def test_wayland_pointer_requires_active_restore_and_verified_window_before_prompt(self):
        fake_window = object()
        fake_app = object()
        with mock.patch.object(runtime, "wayland_session", return_value=True), \
             mock.patch.object(runtime, "wayland_remote_desktop_ready", return_value=True), \
             mock.patch.object(runtime, "find_app", return_value=fake_app), \
             mock.patch.object(runtime, "choose_window", return_value=(0, fake_window)), \
             mock.patch.object(runtime, "find_element", return_value=None), \
             mock.patch.object(runtime, "any_window_active", return_value=False), \
             mock.patch.object(runtime, "has_state", return_value=False), \
             mock.patch.object(runtime, "preferred_action", return_value=None), \
             mock.patch.object(runtime, "select_in_parent", return_value=None), \
             mock.patch.object(runtime, "wayland_verified_window_rect", return_value=runtime.Rect(100, 100, 400, 300)), \
             mock.patch.object(runtime, "open_remote_desktop_eis_fd", side_effect=AssertionError("must not prompt")):
            with self.assertRaises(RuntimeError) as ctx:
                runtime.run_operation({
                    "tool": "click", "app": "fake", "x": 10, "y": 10, "noScreenshot": True,
                })
            self.assertIn("background_unavailable:", str(ctx.exception))

            with self.assertRaises(RuntimeError) as ctx:
                runtime.run_operation({
                    "tool": "click", "app": "fake", "x": 999, "y": 10, "restoreWindow": True, "noScreenshot": True,
                })
            self.assertIn("outside the target window", str(ctx.exception))

    def test_libei_loopback_against_real_libeis(self):
        self._run_libeis_loopback(layout="us")

    def _run_libeis_loopback(self, layout="us", attach_keymap=True):
        eis_lib = load_libeis()
        if eis_lib is None or runtime.load_libei() is None:
            self.skipTest("libei/libeis shared libraries unavailable")
        keymap_bytes = build_xkb_keymap_bytes(layout) if attach_keymap else None
        if attach_keymap and keymap_bytes is None:
            self.skipTest("libxkbcommon keymap unavailable")

        eis = eis_lib.eis_new(None)
        self.assertTrue(eis)
        self.assertEqual(eis_lib.eis_setup_backend_fd(eis), 0)
        client_fd = eis_lib.eis_backend_fd_add_client(eis)
        self.assertGreaterEqual(client_fd, 0)
        eis_fd = eis_lib.eis_get_fd(eis)

        recorded = []
        stop = threading.Event()
        keymap_file = None
        if keymap_bytes is not None:
            keymap_file = tempfile.TemporaryFile()
            keymap_file.write(keymap_bytes)
            keymap_file.flush()

        def run_server():
            try:
                while not stop.is_set():
                    ready, _, _ = select.select([eis_fd], [], [], 0.05)
                    if not ready:
                        continue
                    eis_lib.eis_dispatch(eis)
                    while True:
                        ev = eis_lib.eis_get_event(eis)
                        if not ev:
                            break
                        try:
                            etype = eis_lib.eis_event_get_type(ev)
                            if etype == 1:  # EIS_EVENT_CLIENT_CONNECT
                                client = eis_lib.eis_event_get_client(ev)
                                eis_lib.eis_client_connect(client)
                                seat = eis_lib.eis_client_new_seat(client, b"default")
                                for cap in (
                                    runtime.EI_DEVICE_CAP_POINTER_ABSOLUTE,
                                    runtime.EI_DEVICE_CAP_KEYBOARD,
                                    runtime.EI_DEVICE_CAP_SCROLL,
                                    runtime.EI_DEVICE_CAP_BUTTON,
                                ):
                                    eis_lib.eis_seat_configure_capability(seat, cap)
                                eis_lib.eis_seat_add(seat)
                                eis_lib.eis_seat_unref(seat)
                            elif etype == 3:  # EIS_EVENT_SEAT_BIND
                                seat = eis_lib.eis_event_get_seat(ev)
                                if eis_lib.eis_event_seat_has_capability(ev, runtime.EI_DEVICE_CAP_KEYBOARD):
                                    kbd = eis_lib.eis_seat_new_device(seat)
                                    eis_lib.eis_device_configure_name(kbd, b"kbd")
                                    eis_lib.eis_device_configure_capability(kbd, runtime.EI_DEVICE_CAP_KEYBOARD)
                                    if keymap_file is not None:
                                        km = eis_lib.eis_device_new_keymap(
                                            kbd, runtime.EI_KEYMAP_TYPE_XKB, keymap_file.fileno(), len(keymap_bytes)
                                        )
                                        self.assertTrue(km)
                                        eis_lib.eis_keymap_add(km)
                                        eis_lib.eis_keymap_unref(km)
                                    eis_lib.eis_device_add(kbd)
                                    eis_lib.eis_device_resume(kbd)
                                    eis_lib.eis_device_unref(kbd)
                                if eis_lib.eis_event_seat_has_capability(ev, runtime.EI_DEVICE_CAP_POINTER_ABSOLUTE):
                                    ptr = eis_lib.eis_seat_new_device(seat)
                                    eis_lib.eis_device_configure_name(ptr, b"ptr")
                                    for cap in (
                                        runtime.EI_DEVICE_CAP_POINTER_ABSOLUTE,
                                        runtime.EI_DEVICE_CAP_BUTTON,
                                        runtime.EI_DEVICE_CAP_SCROLL,
                                    ):
                                        eis_lib.eis_device_configure_capability(ptr, cap)
                                    region = eis_lib.eis_device_new_region(ptr)
                                    eis_lib.eis_region_set_offset(region, 0, 0)
                                    eis_lib.eis_region_set_size(region, 1000, 800)
                                    eis_lib.eis_region_add(region)
                                    eis_lib.eis_region_unref(region)
                                    eis_lib.eis_device_add(ptr)
                                    eis_lib.eis_device_resume(ptr)
                                    eis_lib.eis_device_unref(ptr)
                            elif etype == 400:  # EIS_EVENT_POINTER_MOTION_ABSOLUTE
                                recorded.append(("motion", round(eis_lib.eis_event_pointer_get_absolute_x(ev)),
                                                 round(eis_lib.eis_event_pointer_get_absolute_y(ev))))
                            elif etype == 500:  # EIS_EVENT_BUTTON_BUTTON
                                recorded.append(("button", eis_lib.eis_event_button_get_button(ev),
                                                 eis_lib.eis_event_button_get_is_press(ev)))
                            elif etype == 603:  # EIS_EVENT_SCROLL_DISCRETE
                                recorded.append(("scroll", eis_lib.eis_event_scroll_get_discrete_dx(ev),
                                                 eis_lib.eis_event_scroll_get_discrete_dy(ev)))
                            elif etype == 700:  # EIS_EVENT_KEYBOARD_KEY
                                recorded.append(("key", eis_lib.eis_event_keyboard_get_key(ev),
                                                 eis_lib.eis_event_keyboard_get_key_is_press(ev)))
                        finally:
                            eis_lib.eis_event_unref(ev)
            finally:
                eis_lib.eis_unref(eis)

        server = threading.Thread(target=run_server, daemon=True)
        server.start()
        try:
            caps = (
                runtime.EI_DEVICE_CAP_KEYBOARD,
                runtime.EI_DEVICE_CAP_POINTER_ABSOLUTE,
                runtime.EI_DEVICE_CAP_BUTTON,
                runtime.EI_DEVICE_CAP_SCROLL,
            )
            with runtime.LibeiSender(client_fd, caps) as sender:
                sender.wait_ready(caps, timeout=3.0)
                if layout != "us" or not attach_keymap:
                    with self.assertRaises(RuntimeError) as ctx:
                        runtime.ei_type_text(sender, "a")
                    self.assertIn("unsupported capability:", str(ctx.exception))
                    with self.assertRaises(RuntimeError):
                        runtime.ei_hotkey(sender, "ctrl+a")
                    sender.sync(timeout=2.0)
                    return recorded
                runtime.ei_hotkey(sender, "ctrl+f")
                runtime.ei_type_text(sender, "Ab")
                runtime.ei_click_at(sender, 120, 240, "left", 1)
                runtime.ei_scroll_at(sender, 120, 240, "down", 1)
                runtime.ei_drag_between(sender, (50, 60), (150, 160))
                with self.assertRaises(RuntimeError):
                    sender.send_pointer_abs(5000, 5000)
                sender.sync(timeout=2.0)
            time.sleep(0.05)
        finally:
            stop.set()
            server.join(timeout=3.0)
            if keymap_file is not None:
                keymap_file.close()

        self.assertIn(("key", 29, True), recorded)   # KEY_LEFTCTRL down
        self.assertIn(("key", 33, True), recorded)   # KEY_F down
        self.assertIn(("key", 33, False), recorded)  # KEY_F up
        self.assertIn(("key", 29, False), recorded)  # KEY_LEFTCTRL up
        self.assertIn(("key", 42, True), recorded)   # Shift for 'A'
        self.assertIn(("key", 30, True), recorded)   # 'a'
        self.assertIn(("key", 48, True), recorded)   # 'b'
        self.assertIn(("motion", 120, 240), recorded)
        self.assertIn(("button", runtime.BTN_LEFT, True), recorded)
        self.assertIn(("button", runtime.BTN_LEFT, False), recorded)
        self.assertIn(("scroll", 0, 120), recorded)
        self.assertIn(("motion", 50, 60), recorded)
        self.assertIn(("motion", 150, 160), recorded)
        return recorded

    def test_libei_refuses_non_us_and_missing_keymaps_before_sending_keys(self):
        self.assertEqual(self._run_libeis_loopback(layout="fr"), [])
        self.assertEqual(self._run_libeis_loopback(layout="us,fr"), [])
        self.assertEqual(self._run_libeis_loopback(attach_keymap=False), [])

    def test_load_libei_treats_ei_event_pong_get_ping_as_optional(self):
        class FakeLibEiWithoutPing:
            pass

        required = (
            "ei_new_sender", "ei_unref", "ei_configure_name", "ei_setup_backend_fd",
            "ei_get_fd", "ei_dispatch", "ei_get_event", "ei_event_get_type",
            "ei_event_unref", "ei_event_get_seat", "ei_event_get_device",
            "ei_seat_has_capability", "ei_seat_bind_capabilities",
            "ei_device_has_capability", "ei_device_ref", "ei_device_unref",
            "ei_device_start_emulating", "ei_device_stop_emulating", "ei_device_frame",
            "ei_device_pointer_motion_absolute", "ei_device_button_button",
            "ei_device_scroll_discrete", "ei_device_keyboard_key",
            "ei_device_get_region_at", "ei_now",
        )
        fake_lib = FakeLibEiWithoutPing()
        for name in required:
            setattr(fake_lib, name, types.SimpleNamespace())
        with mock.patch.object(runtime.ctypes, "CDLL", return_value=fake_lib):
            loaded = runtime.load_libei()
        self.assertIs(loaded, fake_lib)
        self.assertFalse(hasattr(loaded, "ei_event_pong_get_ping"))
        sender = object.__new__(runtime.LibeiSender)
        sender._lib = loaded
        sender._ei = 1
        sender._disconnected = False
        self.assertFalse(sender._has_ping_api())
        sender.sync()  # Must return early without raising AttributeError.

    def test_token_clear_does_not_unlink_a_rotated_replacement(self):
        with tempfile.TemporaryDirectory() as directory:
            token_path = os.path.join(directory, "state", "remote-desktop.token")
            runtime.save_remote_desktop_token("new-token", token_path)
            runtime.save_remote_desktop_token(None, token_path, expected_token="old-token")
            self.assertEqual(runtime.load_remote_desktop_token(token_path), "new-token")
            runtime.save_remote_desktop_token(None, token_path, expected_token="new-token")
            self.assertIsNone(runtime.load_remote_desktop_token(token_path))

    def test_sigterm_and_deadline_close_pending_portal_request_and_session(self):
        with tempfile.TemporaryDirectory() as directory:
            token_path = os.path.join(directory, "remote-desktop.token")
            bus = FakePortalBus(start_response=0, start_results={"devices": 1}, eis_fd=55)
            seen_timeouts = []

            def pump_sigterm(done, timeout):
                seen_timeouts.append(timeout)
                if len(seen_timeouts) == 3:
                    raise SystemExit(143)
                bus.flush_responses()
                return bool(done())

            with mock.patch.object(runtime, "pump_until", side_effect=pump_sigterm), \
                 mock.patch.object(runtime, "load_libei", return_value=object()):
                with self.assertRaises(SystemExit):
                    runtime.open_remote_desktop_eis_fd(
                        runtime.REMOTE_DESKTOP_DEVICE_KEYBOARD,
                        bus=bus,
                        token_path=token_path,
                        deadline=time.monotonic() + 5.0,
                    )

            self.assertLessEqual(seen_timeouts[2], 5.0)
            self.assertEqual(bus.closed_requests, ["/org/freedesktop/portal/desktop/request/1_1/start"])
            self.assertEqual(bus.closed_sessions, ["/org/freedesktop/portal/desktop/session/1_1/s1"])
            self.assertIsNone(bus._callback)

            with self.assertRaises(RuntimeError) as ctx:
                runtime.open_remote_desktop_eis_fd(
                    runtime.REMOTE_DESKTOP_DEVICE_KEYBOARD,
                    bus=bus,
                    token_path=token_path,
                    deadline=time.monotonic() - 0.1,
                )
            self.assertIn("deadline expired", str(ctx.exception))

    def test_paste_text_preserves_newer_clipboard_owner_updates(self):
        clipboard = {"value": "before"}

        def fake_read():
            return clipboard["value"]

        def fake_write(val):
            clipboard["value"] = val

        # Normal paste restores exact previous value without adding a trailing newline.
        clipboard["value"] = "before"
        with mock.patch.object(runtime, "read_clipboard", side_effect=fake_read), \
             mock.patch.object(runtime, "write_clipboard", side_effect=fake_write), \
             mock.patch.object(runtime.time, "sleep"):
            runtime.paste_text("pasted", send_hotkey=lambda _spec: None)
        self.assertEqual(clipboard["value"], "before")

        # User copying new content during send_hotkey must survive cleanup.
        clipboard["value"] = "before"
        with mock.patch.object(runtime, "read_clipboard", side_effect=fake_read), \
             mock.patch.object(runtime, "write_clipboard", side_effect=fake_write), \
             mock.patch.object(runtime.time, "sleep"):
            runtime.paste_text("pasted", send_hotkey=lambda _spec: clipboard.__setitem__("value", "user-copy"))
        self.assertEqual(clipboard["value"], "user-copy")

        # Send failure must also preserve newer clipboard content.
        def fail_after_copy(_spec):
            clipboard["value"] = "user-copy-on-error"
            raise RuntimeError("boom")

        with mock.patch.object(runtime, "read_clipboard", side_effect=fake_read), \
             mock.patch.object(runtime, "write_clipboard", side_effect=fake_write), \
             mock.patch.object(runtime.time, "sleep"):
            with self.assertRaises(RuntimeError):
                runtime.paste_text("pasted", send_hotkey=fail_after_copy)
        self.assertEqual(clipboard["value"], "user-copy-on-error")

        # Non-text clipboard (read returns None in finally) must not be overwritten with "".
        reads = iter(["before", "pasted", None])
        writes = []
        with mock.patch.object(runtime, "read_clipboard", side_effect=lambda: next(reads)), \
             mock.patch.object(runtime, "write_clipboard", side_effect=writes.append), \
             mock.patch.object(runtime.time, "sleep"):
            runtime.paste_text("pasted", send_hotkey=lambda _spec: None)
        self.assertEqual(writes, ["pasted"])

    def test_find_device_drains_paused_events_before_sending(self):
        events = [types.SimpleNamespace(etype=runtime.EI_EVENT_DEVICE_PAUSED, dev=101)]

        class FakeLib:
            def ei_dispatch(self, _ei):
                return None

            def ei_get_event(self, _ei):
                return events.pop(0) if events else None

            def ei_event_get_type(self, ev):
                return ev.etype

            def ei_event_get_device(self, ev):
                return ev.dev

            def ei_event_unref(self, _ev):
                return None

            def ei_device_has_capability(self, _dev, cap):
                return cap == runtime.EI_DEVICE_CAP_KEYBOARD

        sender = object.__new__(runtime.LibeiSender)
        sender._lib = FakeLib()
        sender._ei = 1
        sender._devices = [101]
        sender._resumed = {101}
        sender._started = {101}
        sender._xkb_group = {}
        sender._disconnected = False
        with self.assertRaises(RuntimeError) as ctx:
            sender.send_key(30, True)
        self.assertIn("no resumed libei keyboard device", str(ctx.exception))
        self.assertNotIn(101, sender._resumed)

    def test_drag_releases_button_on_press_device(self):
        calls = []

        class TwoDeviceSender:
            def __init__(self):
                self.count = 0

            def send_pointer_abs(self, x, y):
                self.count += 1
                dev = "dev-a" if self.count == 1 else "dev-b"
                calls.append(("move", dev, round(x), round(y)))
                return dev

            def send_button(self, code, is_press, preferred=None):
                calls.append(("button", code, is_press, preferred))

        with mock.patch.object(runtime.time, "sleep"):
            runtime.ei_drag_between(TwoDeviceSender(), (10, 20), (130, 140))
        self.assertEqual(calls[1], ("button", runtime.BTN_LEFT, True, "dev-a"))
        self.assertEqual(calls[-1], ("button", runtime.BTN_LEFT, False, "dev-a"))

    def test_type_text_rejects_over_600_chars_before_prompt(self):
        fake_window = object()
        fake_app = object()
        with mock.patch.object(runtime, "wayland_session", return_value=True), \
             mock.patch.object(runtime, "wayland_remote_desktop_ready", return_value=True), \
             mock.patch.object(runtime, "find_app", return_value=fake_app), \
             mock.patch.object(runtime, "choose_window", return_value=(0, fake_window)), \
             mock.patch.object(runtime, "find_element", return_value=None), \
             mock.patch.object(runtime, "any_window_active", return_value=True), \
             mock.patch.object(runtime, "has_state", return_value=True), \
             mock.patch.object(runtime, "insert_focused_text", return_value=None), \
             mock.patch.object(runtime, "open_remote_desktop_eis_fd", side_effect=AssertionError("must not prompt")):
            with self.assertRaises(RuntimeError) as ctx:
                runtime.run_operation({"tool": "type_text", "app": "fake", "text": "a" * 601, "noScreenshot": True})
        self.assertIn("600 characters", str(ctx.exception))

    def test_pointer_resolves_coords_after_consent_uses_scoped_caps_and_checks_focus(self):
        fake_window = object()
        fake_app = object()
        rects = iter([
            runtime.Rect(100, 100, 400, 300),
            runtime.Rect(250, 200, 400, 300),
        ])
        seen_caps = []
        seen_points = []
        seen_deadlines = []

        @contextmanager
        def fake_sender(_devices, require_caps=None, deadline=None):
            seen_caps.append(tuple(require_caps or ()))
            seen_deadlines.append(deadline)
            yield object()

        with mock.patch.object(runtime, "wayland_session", return_value=True), \
             mock.patch.object(runtime, "wayland_remote_desktop_ready", return_value=True), \
             mock.patch.object(runtime, "find_app", return_value=fake_app), \
             mock.patch.object(runtime, "choose_window", return_value=(0, fake_window)), \
             mock.patch.object(runtime, "find_element", return_value=None), \
             mock.patch.object(runtime, "any_window_active", return_value=True), \
             mock.patch.object(runtime, "has_state", return_value=True), \
             mock.patch.object(runtime, "preferred_action", return_value=None), \
             mock.patch.object(runtime, "select_in_parent", return_value=None), \
             mock.patch.object(runtime, "restore_pointer_window"), \
             mock.patch.object(runtime, "wayland_verified_window_rect", side_effect=lambda *_: next(rects)), \
             mock.patch.object(runtime, "wayland_remote_desktop_sender", side_effect=fake_sender), \
             mock.patch.object(runtime, "ei_click_at", side_effect=lambda _s, x, y, *_a: seen_points.append((x, y))), \
             mock.patch.object(runtime, "make_snapshot", return_value={"window": {}}):
            before = time.monotonic()
            result = runtime.run_operation({
                "tool": "click", "app": "fake", "x": 10, "y": 20, "restoreWindow": True, "noScreenshot": True,
            })

        self.assertEqual(seen_points, [(260.0, 220.0)])
        self.assertEqual(seen_caps, [(runtime.EI_DEVICE_CAP_POINTER_ABSOLUTE, runtime.EI_DEVICE_CAP_BUTTON)])
        self.assertLessEqual(seen_deadlines[0] - before, runtime.REMOTE_DESKTOP_CALLER_TIMEOUT_SECONDS - runtime.REMOTE_DESKTOP_MIN_EXECUTION_RESERVE_SECONDS + 1.0)
        self.assertEqual(result["action"]["path"], "portal-libei")
        self.assertEqual(result["action"]["verification"], {"state": "unverified", "reason": "synthetic_input"})

        # Scroll requires only POINTER_ABSOLUTE and SCROLL (not BUTTON).
        seen_caps.clear()
        rects = iter([runtime.Rect(100, 100, 400, 300), runtime.Rect(100, 100, 400, 300)])
        with mock.patch.object(runtime, "wayland_session", return_value=True), \
             mock.patch.object(runtime, "wayland_remote_desktop_ready", return_value=True), \
             mock.patch.object(runtime, "find_app", return_value=fake_app), \
             mock.patch.object(runtime, "choose_window", return_value=(0, fake_window)), \
             mock.patch.object(runtime, "find_element", return_value=None), \
             mock.patch.object(runtime, "any_window_active", return_value=True), \
             mock.patch.object(runtime, "has_state", return_value=True), \
             mock.patch.object(runtime, "scroll_without_pointer", return_value=None), \
             mock.patch.object(runtime, "restore_pointer_window"), \
             mock.patch.object(runtime, "wayland_verified_window_rect", side_effect=lambda *_: next(rects)), \
             mock.patch.object(runtime, "wayland_remote_desktop_sender", side_effect=fake_sender), \
             mock.patch.object(runtime, "ei_scroll_at"), \
             mock.patch.object(runtime, "make_snapshot", return_value={"window": {}}):
            scroll_result = runtime.run_operation({
                "tool": "scroll", "app": "fake", "x": 10, "y": 20, "direction": "down", "restoreWindow": True, "noScreenshot": True,
            })
        self.assertEqual(seen_caps, [(runtime.EI_DEVICE_CAP_POINTER_ABSOLUTE, runtime.EI_DEVICE_CAP_SCROLL)])
        self.assertEqual(scroll_result["action"]["verification"], {"state": "unverified", "reason": "synthetic_input"})

    def test_post_consent_focus_loss_blocks_all_input_paths(self):
        fake_window = object()
        fake_app = object()

        def run_losing_focus(op, extra_patches=()):
            active = {"value": True}

            @contextmanager
            def losing_sender(_devices, require_caps=None, deadline=None):
                active["value"] = False
                yield object()

            patches = [
                mock.patch.object(runtime, "wayland_session", return_value=True),
                mock.patch.object(runtime, "wayland_remote_desktop_ready", return_value=True),
                mock.patch.object(runtime, "find_app", return_value=fake_app),
                mock.patch.object(runtime, "choose_window", return_value=(0, fake_window)),
                mock.patch.object(runtime, "find_element", return_value=None),
                mock.patch.object(runtime, "any_window_active", return_value=True),
                mock.patch.object(runtime, "has_state", side_effect=lambda *_: active["value"]),
                mock.patch.object(runtime, "preferred_action", return_value=None),
                mock.patch.object(runtime, "select_in_parent", return_value=None),
                mock.patch.object(runtime, "restore_pointer_window"),
                mock.patch.object(runtime, "insert_focused_text", return_value=None),
                mock.patch.object(runtime, "activate_focused_entry", return_value=None),
                mock.patch.object(runtime, "wayland_verified_window_rect", return_value=runtime.Rect(100, 100, 400, 300)),
                mock.patch.object(runtime, "wayland_remote_desktop_sender", side_effect=losing_sender),
                mock.patch.object(runtime, "ei_click_at", side_effect=AssertionError("must not click")),
                mock.patch.object(runtime, "ei_type_text", side_effect=AssertionError("must not type")),
                mock.patch.object(runtime, "ei_press_key", side_effect=AssertionError("must not press")),
                mock.patch.object(runtime, "ei_hotkey", side_effect=AssertionError("must not hotkey")),
                mock.patch.object(runtime, "paste_text", side_effect=AssertionError("must not paste")),
                mock.patch.object(runtime.shutil, "which", return_value="/usr/bin/wl-copy"),
            ]
            patches.extend(extra_patches)
            for p in patches:
                p.start()
            try:
                with self.assertRaises(RuntimeError) as ctx:
                    runtime.run_operation(op)
                self.assertIn("window_not_focused:", str(ctx.exception))
            finally:
                for p in reversed(patches):
                    p.stop()

        run_losing_focus({"tool": "click", "app": "fake", "x": 10, "y": 10, "restoreWindow": True, "noScreenshot": True})
        run_losing_focus({"tool": "type_text", "app": "fake", "text": "hi", "noScreenshot": True})
        run_losing_focus({"tool": "press_key", "app": "fake", "key": "Return", "noScreenshot": True})
        run_losing_focus({"tool": "hotkey", "app": "fake", "key": "ctrl+f", "noScreenshot": True})
        run_losing_focus({"tool": "paste_text", "app": "fake", "text": "hello", "noScreenshot": True})

        # Also verify paste_text refuses ctrl+v if focus drops after write_clipboard.
        active = {"value": True}

        @contextmanager
        def staying_sender(_devices, require_caps=None, deadline=None):
            yield object()

        def lose_focus_before_hotkey(_text, send_hotkey=None, **_kwargs):
            active["value"] = False
            send_hotkey("ctrl+v")

        with mock.patch.object(runtime, "wayland_session", return_value=True), \
             mock.patch.object(runtime, "wayland_remote_desktop_ready", return_value=True), \
             mock.patch.object(runtime, "find_app", return_value=fake_app), \
             mock.patch.object(runtime, "choose_window", return_value=(0, fake_window)), \
             mock.patch.object(runtime, "find_element", return_value=None), \
             mock.patch.object(runtime, "any_window_active", return_value=True), \
             mock.patch.object(runtime, "has_state", side_effect=lambda *_: active["value"]), \
             mock.patch.object(runtime, "insert_focused_text", return_value=None), \
             mock.patch.object(runtime, "wayland_remote_desktop_sender", side_effect=staying_sender), \
             mock.patch.object(runtime, "paste_text", side_effect=lose_focus_before_hotkey), \
             mock.patch.object(runtime, "ei_hotkey", side_effect=AssertionError("must not send ctrl+v")), \
             mock.patch.object(runtime.shutil, "which", return_value="/usr/bin/wl-copy"):
            with self.assertRaises(RuntimeError) as ctx:
                runtime.run_operation({"tool": "paste_text", "app": "fake", "text": "hello", "noScreenshot": True})
            self.assertIn("window_not_focused:", str(ctx.exception))

    def test_window_changed_overrides_portal_verification_on_snapshot_fallback(self):
        fake_window = object()
        fake_app = object()

        @contextmanager
        def fake_sender(_devices, require_caps=None, deadline=None):
            yield object()

        def fail_first_snapshot(_app, _shot, window_id, window_index):
            if window_index is not None:
                raise RuntimeError("window closed")
            return {"window": {"index": 0}}

        with mock.patch.object(runtime, "wayland_session", return_value=True), \
             mock.patch.object(runtime, "wayland_remote_desktop_ready", return_value=True), \
             mock.patch.object(runtime, "find_app", return_value=fake_app), \
             mock.patch.object(runtime, "choose_window", return_value=(1, fake_window)), \
             mock.patch.object(runtime, "find_element", return_value=None), \
             mock.patch.object(runtime, "any_window_active", return_value=True), \
             mock.patch.object(runtime, "has_state", return_value=True), \
             mock.patch.object(runtime, "preferred_action", return_value=None), \
             mock.patch.object(runtime, "select_in_parent", return_value=None), \
             mock.patch.object(runtime, "restore_pointer_window"), \
             mock.patch.object(runtime, "wayland_verified_window_rect", return_value=runtime.Rect(10, 10, 400, 300)), \
             mock.patch.object(runtime, "wayland_remote_desktop_sender", side_effect=fake_sender), \
             mock.patch.object(runtime, "ei_click_at"), \
             mock.patch.object(runtime, "make_snapshot", side_effect=fail_first_snapshot):
            result = runtime.run_operation({
                "tool": "click", "app": "fake", "windowIndex": 1, "x": 10, "y": 20,
                "restoreWindow": True, "noScreenshot": True,
            })
        self.assertEqual(result["action"]["path"], "portal-libei")
        self.assertEqual(result["action"]["verification"], {"state": "unverified", "reason": "window_changed"})

    def test_post_sync_focus_loss_blocks_first_key_in_type_text_and_hotkey(self):
        fake_window = object()
        active = {"value": True}

        class SyncLosingFocusSender:
            def ensure_us_layout(self, _checks, **_kwargs):
                active["value"] = False
                return ("dev", 0, 1)

            def send_key(self, *_args):
                raise AssertionError("must not emit any key")

        with mock.patch.object(runtime, "has_state", side_effect=lambda *_: active["value"]):
            with self.assertRaises(RuntimeError) as ctx:
                runtime.ei_type_text(SyncLosingFocusSender(), "hi", window=fake_window)
            self.assertIn("text_input_incomplete:", str(ctx.exception))

            active["value"] = True
            with self.assertRaises(RuntimeError) as ctx:
                runtime.ei_hotkey(SyncLosingFocusSender(), "ctrl+f", window=fake_window)
            self.assertIn("window_not_focused:", str(ctx.exception))

    def test_type_text_aborts_if_xkb_group_changes_mid_typing(self):
        sent = []
        groups = [0, 1]

        class GroupSwitchingSender:
            def ensure_us_layout(self, _checks, **_kwargs):
                return ("dev", 0, 2)

            def active_xkb_group(self, _dev):
                return groups.pop(0) if groups else 1

            def send_key(self, code, is_press):
                sent.append((code, is_press))

        with mock.patch.object(runtime.time, "sleep"):
            with self.assertRaises(RuntimeError) as ctx:
                runtime.ei_type_text(GroupSwitchingSender(), "a" * 90)
        self.assertIn("layout changed after 80 of 90 characters", str(ctx.exception))
        self.assertEqual(len(sent), 160)

    def test_verify_us_xkb_keymap_rejects_caps_lock_when_requested(self):
        keymap_bytes = build_xkb_keymap_bytes("us")
        if keymap_bytes is None:
            self.skipTest("libxkbcommon keymap unavailable")
        checks = [("a", 30, False, ord("a"))]
        # Lock modifier is bit 1 in standard XKB US keymap.
        with self.assertRaises(RuntimeError) as ctx:
            runtime.verify_us_xkb_keymap(keymap_bytes, 0, checks, mods_locked=0x2, check_caps_lock=True)
        self.assertIn("Caps Lock", str(ctx.exception))
        self.assertEqual(runtime.verify_us_xkb_keymap(keymap_bytes, 0, checks, mods_locked=0x0, check_caps_lock=True), (0, 1))
        self.assertEqual(runtime.verify_us_xkb_keymap(keymap_bytes, 0, checks, mods_locked=0x2, check_caps_lock=False), (0, 1))

    def test_paste_text_aborts_before_ctrl_v_on_clipboard_mismatch(self):
        clipboard = {"value": "before"}
        writes = []

        def fake_read():
            return clipboard["value"]

        def fake_write(val):
            writes.append(val)
            clipboard["value"] = "user-overwrote" if val == "pasted" else val

        with mock.patch.object(runtime, "read_clipboard", side_effect=fake_read), \
             mock.patch.object(runtime, "write_clipboard", side_effect=fake_write), \
             mock.patch.object(runtime.time, "sleep"):
            with self.assertRaises(RuntimeError) as ctx:
                runtime.paste_text(
                    "pasted",
                    send_hotkey=lambda _spec: (_ for _ in ()).throw(AssertionError("must not send ctrl+v")),
                    abort_on_mismatch=True,
                )
        self.assertIn("clipboard_changed:", str(ctx.exception))
        self.assertEqual(clipboard["value"], "user-overwrote")
        self.assertEqual(writes, ["pasted"])

    def test_clipboard_preserves_crlf_and_cr_line_endings(self):
        sent = []
        raw_result = types.SimpleNamespace(returncode=0, stdout=b"a\r\nb\rc")
        with mock.patch.object(runtime.shutil, "which", side_effect=lambda cmd: f"/usr/bin/{cmd}" if cmd in ("wl-paste", "wl-copy") else None), \
             mock.patch.object(runtime.subprocess, "run", side_effect=lambda cmd, **kw: (sent.append((cmd, kw.get("input"))), raw_result)[1]):
            self.assertEqual(runtime.read_clipboard(), "a\r\nb\rc")
            runtime.write_clipboard("a\r\nb\rc")
        self.assertEqual(sent[0][0], ["wl-paste", "--no-newline"])
        self.assertEqual(sent[1], (["wl-copy"], b"a\r\nb\rc"))

        # Verify CRLF text passes exact Wayland abort_on_mismatch comparison and sends ctrl+v cleanly.
        clipboard = {"value": "before"}
        pasted = []
        with mock.patch.object(runtime, "read_clipboard", side_effect=lambda: clipboard["value"]), \
             mock.patch.object(runtime, "write_clipboard", side_effect=lambda val: clipboard.__setitem__("value", val)), \
             mock.patch.object(runtime.time, "sleep"):
            runtime.paste_text("a\r\nb", send_hotkey=pasted.append, abort_on_mismatch=True)
        self.assertEqual(pasted, ["ctrl+v"])
        self.assertEqual(clipboard["value"], "before")

    def test_ei_hotkey_rechecks_focus_after_before_key_hook(self):
        fake_window = object()
        active = {"value": True}

        class ReadySender:
            def ensure_us_layout(self, _checks, **_kwargs):
                return ("dev", 0, 1)

            def send_key(self, *_args):
                raise AssertionError("must not emit key after focus dropped during before_key")

        def lose_focus():
            active["value"] = False

        with mock.patch.object(runtime, "has_state", side_effect=lambda *_: active["value"]):
            with self.assertRaises(RuntimeError) as ctx:
                runtime.ei_hotkey(ReadySender(), "ctrl+v", window=fake_window, before_key=lose_focus)
        self.assertIn("window_not_focused:", str(ctx.exception))

    def test_paste_text_rechecks_clipboard_after_layout_sync_and_requires_reader(self):
        fake_window = object()
        fake_app = object()

        class SyncChangingClipboardSender:
            def ensure_us_layout(self, _checks, **_kwargs):
                clipboard["value"] = "user-copied-during-sync"
                return ("dev", 0, 1)

            def send_key(self, *_args):
                raise AssertionError("must not emit ctrl+v after clipboard changed during sync")

        clipboard = {"value": "before"}

        @contextmanager
        def fake_sender(_devices, require_caps=None, deadline=None):
            yield SyncChangingClipboardSender()

        # First confirm Wayland paste_text refuses before opening portal when no reader tool exists.
        with mock.patch.object(runtime, "wayland_session", return_value=True), \
             mock.patch.object(runtime, "wayland_remote_desktop_ready", return_value=True), \
             mock.patch.object(runtime, "find_app", return_value=fake_app), \
             mock.patch.object(runtime, "choose_window", return_value=(0, fake_window)), \
             mock.patch.object(runtime, "find_element", return_value=None), \
             mock.patch.object(runtime, "any_window_active", return_value=True), \
             mock.patch.object(runtime, "has_state", return_value=True), \
             mock.patch.object(runtime, "insert_focused_text", return_value=None), \
             mock.patch.object(runtime.shutil, "which", side_effect=lambda cmd: "/usr/bin/wl-copy" if cmd == "wl-copy" else None), \
             mock.patch.object(runtime, "open_remote_desktop_eis_fd", side_effect=AssertionError("must not prompt")):
            with self.assertRaises(RuntimeError) as ctx:
                runtime.run_operation({"tool": "paste_text", "app": "fake", "text": "hello", "noScreenshot": True})
        self.assertIn("wl-paste", str(ctx.exception))

        # Then confirm clipboard change during ensure_us_layout() sync aborts before ctrl+v.
        with mock.patch.object(runtime, "wayland_session", return_value=True), \
             mock.patch.object(runtime, "wayland_remote_desktop_ready", return_value=True), \
             mock.patch.object(runtime, "find_app", return_value=fake_app), \
             mock.patch.object(runtime, "choose_window", return_value=(0, fake_window)), \
             mock.patch.object(runtime, "find_element", return_value=None), \
             mock.patch.object(runtime, "any_window_active", return_value=True), \
             mock.patch.object(runtime, "has_state", return_value=True), \
             mock.patch.object(runtime, "insert_focused_text", return_value=None), \
             mock.patch.object(runtime.shutil, "which", return_value="/usr/bin/wl-copy"), \
             mock.patch.object(runtime, "wayland_remote_desktop_sender", side_effect=fake_sender), \
             mock.patch.object(runtime, "read_clipboard", side_effect=lambda: clipboard["value"]), \
             mock.patch.object(runtime, "write_clipboard", side_effect=lambda val: clipboard.__setitem__("value", val)), \
             mock.patch.object(runtime.time, "sleep"):
            with self.assertRaises(RuntimeError) as ctx:
                runtime.run_operation({"tool": "paste_text", "app": "fake", "text": "hello", "noScreenshot": True})
        self.assertIn("clipboard_changed:", str(ctx.exception))
        self.assertEqual(clipboard["value"], "user-copied-during-sync")

    def test_pointer_rechecks_focus_after_post_consent_geometry_lookup(self):
        fake_window = object()
        fake_app = object()
        active = {"value": True}

        @contextmanager
        def fake_sender(_devices, require_caps=None, deadline=None):
            yield object()

        call_count = {"rect": 0}

        def lose_focus_on_second_rect(*_args):
            call_count["rect"] += 1
            if call_count["rect"] == 2:
                active["value"] = False
            return runtime.Rect(100, 100, 400, 300)

        with mock.patch.object(runtime, "wayland_session", return_value=True), \
             mock.patch.object(runtime, "wayland_remote_desktop_ready", return_value=True), \
             mock.patch.object(runtime, "find_app", return_value=fake_app), \
             mock.patch.object(runtime, "choose_window", return_value=(0, fake_window)), \
             mock.patch.object(runtime, "find_element", return_value=None), \
             mock.patch.object(runtime, "any_window_active", return_value=True), \
             mock.patch.object(runtime, "has_state", side_effect=lambda *_: active["value"]), \
             mock.patch.object(runtime, "preferred_action", return_value=None), \
             mock.patch.object(runtime, "select_in_parent", return_value=None), \
             mock.patch.object(runtime, "restore_pointer_window"), \
             mock.patch.object(runtime, "wayland_verified_window_rect", side_effect=lose_focus_on_second_rect), \
             mock.patch.object(runtime, "wayland_remote_desktop_sender", side_effect=fake_sender), \
             mock.patch.object(runtime, "ei_click_at", side_effect=AssertionError("must not click")):
            with self.assertRaises(RuntimeError) as ctx:
                runtime.run_operation({
                    "tool": "click", "app": "fake", "x": 10, "y": 20, "restoreWindow": True, "noScreenshot": True,
                })
        self.assertIn("window_not_focused:", str(ctx.exception))


if __name__ == "__main__":
    unittest.main()
