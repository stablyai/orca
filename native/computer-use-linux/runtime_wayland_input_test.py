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
        self.closed_sessions = []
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
        eis_lib = load_libeis()
        if eis_lib is None or runtime.load_libei() is None:
            self.skipTest("libei/libeis shared libraries unavailable")

        eis = eis_lib.eis_new(None)
        self.assertTrue(eis)
        self.assertEqual(eis_lib.eis_setup_backend_fd(eis), 0)
        client_fd = eis_lib.eis_backend_fd_add_client(eis)
        self.assertGreaterEqual(client_fd, 0)
        eis_fd = eis_lib.eis_get_fd(eis)

        recorded = []
        stop = threading.Event()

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


if __name__ == "__main__":
    unittest.main()
