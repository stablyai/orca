"""COSMIC window geometry and capture through the compositor's Wayland protocols."""

import ctypes as C
import mmap
import os
import re
import tempfile
import time

P = C.c_void_p


class Interface(C.Structure):
    pass


class Message(C.Structure):
    _fields_ = [("name", C.c_char_p), ("signature", C.c_char_p),
                ("types", C.POINTER(C.POINTER(Interface)))]


Interface._fields_ = [("name", C.c_char_p), ("version", C.c_int),
                      ("method_count", C.c_int), ("methods", C.POINTER(Message)),
                      ("event_count", C.c_int), ("events", C.POINTER(Message))]


class Array(C.Structure):
    _fields_ = [("size", C.c_size_t), ("alloc", C.c_size_t), ("data", P)]


class Argument(C.Union):
    _fields_ = [("i", C.c_int32), ("u", C.c_uint32), ("s", C.c_char_p),
                ("o", P), ("a", C.POINTER(Array)), ("h", C.c_int32)]


Dispatcher = C.CFUNCTYPE(C.c_int, P, P, C.c_uint32, C.POINTER(Message), C.POINTER(Argument))

# Protocol versions are deliberately pinned to the versions used here.
# Signatures are from ext-foreign-toplevel-list-v1, cosmic-toplevel-info-v1,
# ext-image-capture-source-v1, ext-image-copy-capture-v1 and xdg-output-v1.
PROTOCOLS = {
    "ext_foreign_toplevel_list_v1": (1, ["stop:", "destroy:"],
                                    ["toplevel:n ext_foreign_toplevel_handle_v1", "finished:"]),
    "ext_foreign_toplevel_handle_v1": (1, ["destroy:"],
                                      ["closed:", "done:", "title:s", "app_id:s", "identifier:s"]),
    "zcosmic_toplevel_info_v1": (2, ["stop:", "get_cosmic_toplevel:2no zcosmic_toplevel_handle_v1 ext_foreign_toplevel_handle_v1"],
                                 ["toplevel:n zcosmic_toplevel_handle_v1", "finished:", "done:2"]),
    "zcosmic_toplevel_handle_v1": (2, ["destroy:"],
                                   ["closed:", "done:", "title:s", "app_id:s", "output_enter:o wl_output",
                                    "output_leave:o wl_output", "workspace_enter:o", "workspace_leave:o",
                                    "state:a", "geometry:2oiiii wl_output"]),
    "zxdg_output_manager_v1": (2, ["destroy:", "get_xdg_output:no zxdg_output_v1 wl_output"], []),
    "zxdg_output_v1": (2, ["destroy:"],
                       ["logical_position:ii", "logical_size:ii", "done:", "name:2s", "description:2s"]),
    "ext_foreign_toplevel_image_capture_source_manager_v1": (
        1, ["create_source:no ext_image_capture_source_v1 ext_foreign_toplevel_handle_v1", "destroy:"], []),
    "ext_image_capture_source_v1": (1, ["destroy:"], []),
    "ext_image_copy_capture_manager_v1": (
        1, ["create_session:nou ext_image_copy_capture_session_v1 ext_image_capture_source_v1",
            "create_pointer_cursor_session:noo ext_image_copy_capture_cursor_session_v1 ext_image_capture_source_v1 wl_pointer",
            "destroy:"], []),
    "ext_image_copy_capture_cursor_session_v1": (1, [], []),
    "ext_image_copy_capture_session_v1": (
        1, ["create_frame:n ext_image_copy_capture_frame_v1", "destroy:"],
        ["buffer_size:uu", "shm_format:u", "dmabuf_device:a", "dmabuf_format:ua", "done:", "stopped:"]),
    "ext_image_copy_capture_frame_v1": (
        1, ["destroy:", "attach_buffer:o wl_buffer", "damage_buffer:iiii", "capture:"],
        ["transform:u", "damage:iiii", "presentation_time:uuu", "ready:", "failed:u"]),
}


class Wayland:
    def __init__(self):
        self.lib = C.CDLL("libwayland-client.so.0")
        for name, result, args in (
            ("wl_display_connect", P, [C.c_char_p]),
            ("wl_display_disconnect", None, [P]),
            ("wl_display_roundtrip", C.c_int, [P]),
            ("wl_proxy_get_version", C.c_uint32, [P]),
            ("wl_proxy_marshal_array_flags", P, [P, C.c_uint32, C.POINTER(Interface),
                                                C.c_uint32, C.c_uint32, C.POINTER(Argument)]),
            ("wl_proxy_add_dispatcher", C.c_int, [P, Dispatcher, P, P]),
        ):
            function = getattr(self.lib, name)
            function.restype, function.argtypes = result, args
        self.interfaces = {name: Interface.in_dll(self.lib, name + "_interface") for name in
                           ("wl_registry", "wl_output", "wl_shm", "wl_shm_pool", "wl_buffer", "wl_pointer")}
        self.interfaces.update({name: Interface(name.encode(), spec[0]) for name, spec in PROTOCOLS.items()})
        self.metadata = []
        for name, (_, requests, events) in PROTOCOLS.items():
            interface = self.interfaces[name]
            interface.methods = self.messages(requests)
            interface.method_count = len(requests)
            interface.events = self.messages(events)
            interface.event_count = len(events)
        self.callbacks = {}
        self.error = None
        self.globals = {}
        self.outputs = {}
        self.display = self.lib.wl_display_connect(None)
        if not self.display:
            raise RuntimeError("could not connect to COSMIC Wayland display")
        try:
            registry = self.request(self.display, 1, "n", (None,), "wl_registry")
            def registry_event(event, args):
                if event == "global":
                    ident, name, version = args
                    self.globals[name] = (ident, version)
                    if name == "wl_output":
                        self.outputs[ident] = version
                elif event == "global_remove":
                    self.outputs.pop(args[0], None)
            self.listen(registry, registry_event)
            self.registry = registry
            self.sync()
        except BaseException:
            self.close()
            raise

    def messages(self, specs):
        messages = (Message * len(specs))()
        self.metadata.append(messages)
        for index, spec in enumerate(specs):
            name, rest = spec.split(":", 1)
            signature, *types = rest.split(" ") if rest else [""]
            pointers = (C.POINTER(Interface) * len(signature.lstrip("0123456789")))()
            type_index = 0
            for arg_index, arg in enumerate(signature.lstrip("0123456789")):
                if arg in "on" and type_index < len(types):
                    pointers[arg_index] = C.pointer(self.interfaces[types[type_index]])
                    type_index += 1
            self.metadata.append(pointers)
            messages[index] = Message(name.encode(), signature.encode(), pointers)
        return messages

    def request(self, proxy, opcode, signature, values, constructor=None, version=None):
        args = (Argument * len(values))()
        for arg, kind, value in zip(args, signature, values):
            setattr(arg, "o" if kind == "n" else kind, value.encode() if kind == "s" else value)
        target = C.pointer(self.interfaces[constructor]) if constructor else None
        version = version if version is not None else self.lib.wl_proxy_get_version(proxy)
        result = self.lib.wl_proxy_marshal_array_flags(proxy, opcode, target, version, 0, args)
        if constructor and not result:
            raise RuntimeError("Wayland object creation failed")
        return result

    def bind(self, name, version):
        ident, available = self.globals[name]
        if available < version:
            raise RuntimeError(f"COSMIC requires {name} version {version}")
        return self.request(self.registry, 0, "usun", (ident, name, version, None), name, version)

    def listen(self, proxy, callback):
        def dispatch(_impl, _proxy, _opcode, message, args):
            try:
                signature = message.contents.signature.decode().lstrip("0123456789").replace("?", "")
                values = [getattr(args[index], "o" if kind == "n" else kind) for index, kind in enumerate(signature)]
                callback(message.contents.name.decode(), [value.decode() if isinstance(value, bytes) else value
                                                        for value in values])
                return 0
            except Exception as error:
                self.error = error
                return -1
        dispatcher = Dispatcher(dispatch)
        self.callbacks[proxy] = dispatcher
        if self.lib.wl_proxy_add_dispatcher(proxy, dispatcher, None, None) != 0:
            raise RuntimeError("could not listen to Wayland object")

    def sync(self):
        if self.lib.wl_display_roundtrip(self.display) < 0 or self.error:
            raise RuntimeError("COSMIC Wayland protocol failed") from self.error

    def wait(self, predicate):
        deadline = time.monotonic() + 3
        while not predicate():
            self.sync()
            if time.monotonic() >= deadline:
                raise RuntimeError("COSMIC Wayland capture timed out")
            time.sleep(0.01)

    def close(self):
        if self.display:
            self.lib.wl_display_disconnect(self.display)
            self.display = None

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()


WINDOW_LIST = "ext_foreign_toplevel_list_v1"
WINDOW_INFO = "zcosmic_toplevel_info_v1"
SOURCE = "ext_foreign_toplevel_image_capture_source_manager_v1"
CAPTURE = "ext_image_copy_capture_manager_v1"
OUTPUT = "zxdg_output_manager_v1"


def normalize_app(name):
    return name.casefold().removesuffix(".desktop")


def matches_app(app_id, names):
    identity = normalize_app(app_id)
    if not identity:
        return False
    for name in names:
        candidate = normalize_app(name)
        if candidate == identity:
            return True
        # Desktop IDs with a namespace require a full match, never just their final component.
        if "." not in identity and "." not in candidate:
            if re.sub(r"[ _-]", "", candidate) == re.sub(r"[ _-]", "", identity):
                return True
    return False


def app_names(name, pid):
    names = [name]
    try:
        names.append(os.path.basename(os.readlink(f"/proc/{pid}/exe")))
        with open(f"/proc/{pid}/comm", encoding="utf-8") as stream:
            names.append(stream.read().strip())
    except OSError:
        pass
    try:
        with open(f"/proc/{pid}/environ", "rb") as stream:
            for entry in stream.read(1024 * 1024).split(b"\0"):
                key, _, value = entry.partition(b"=")
                if key in (b"GIO_LAUNCHED_DESKTOP_FILE", b"FLATPAK_ID") and value:
                    names.append(os.path.basename(os.fsdecode(value)))
    except OSError:
        pass
    return names


def list_windows(connection):
    windows = {}
    listing = connection.bind(WINDOW_LIST, 1)

    def new_window(event, values):
        if event != "toplevel":
            return
        handle, = values
        info = windows[handle] = {}

        def window_event(event, values):
            if event == "closed":
                windows.pop(handle, None)
            elif event in ("title", "app_id", "identifier"):
                info[event] = values[0]
        connection.listen(handle, window_event)

    connection.listen(listing, new_window)
    connection.sync()
    return windows


def match_window(windows, names, title):
    matches = [handle for handle, info in windows.items()
               if title and info.get("title") == title and info.get("identifier")
               and matches_app(info.get("app_id", ""), names)]
    if len(matches) != 1:
        raise RuntimeError("no single COSMIC window matches the app identity and window title")
    return matches[0], windows[matches[0]]


def target_window(connection, names, title):
    return match_window(list_windows(connection), names, title)


def capture_ready():
    with Wayland() as connection:
        return (all(name in connection.globals for name in (WINDOW_LIST, SOURCE, CAPTURE, "wl_shm"))
                and all(connection.globals.get(name, (0, 0))[1] >= 2 for name in (WINDOW_INFO, OUTPUT)))


def geometry_ready():
    with Wayland() as connection:
        return all(connection.globals.get(name, (0, 0))[1] >= version
                   for name, version in ((WINDOW_LIST, 1), (WINDOW_INFO, 2), (OUTPUT, 2)))


def window_geometry(names, title, pointer=False, screenshot=False):
    with Wayland() as connection:
        target, info = target_window(connection, names, title)
        # The compositor supplies an output-relative logical rectangle and active state.
        # Only a single output is used to avoid ambiguous cross-output input transforms.
        manager = connection.bind(OUTPUT, 2)
        outputs = {}
        for ident, version in connection.outputs.items():
            output = connection.request(connection.registry, 0, "usun", (ident, "wl_output", min(2, version), None),
                                        "wl_output", min(2, version))
            connection.listen(output, lambda *_: None)
            metrics = outputs[output] = {}
            logical = connection.request(manager, 1, "no", (None, output), "zxdg_output_v1")
            connection.listen(logical, lambda event, args, metrics=metrics: metrics.update({event: tuple(args)}))
        cosmic = connection.bind(WINDOW_INFO, 2)
        connection.listen(cosmic, lambda *_: None)
        handle = connection.request(cosmic, 1, "no", (None, target), "zcosmic_toplevel_handle_v1")
        state, geometry = set(), {}
        def window_event(event, args):
            if event == "state":
                array = args[0].contents
                state.clear()
                state.update(C.cast(array.data, C.POINTER(C.c_uint32))[i] for i in range(array.size // 4))
            elif event == "geometry":
                geometry[args[0]] = tuple(args[1:])
            elif event == "output_leave":
                geometry.pop(args[0], None)
        connection.listen(handle, window_event)
        connection.sync()
        connection.wait(lambda: bool(geometry) or bool(state))
        connection.sync()
        if 2 not in state or 1 in state:
            raise RuntimeError("the COSMIC target must be active")
        if not pointer and not screenshot:
            return info["identifier"]
        if screenshot:
            dimensions = {rect[2:] for rect in geometry.values()}
            if len(dimensions) != 1:
                raise RuntimeError("COSMIC window logical dimensions are ambiguous")
            return info["identifier"], dimensions.pop()
        if len(geometry) != 1:
            raise RuntimeError("the COSMIC target must be contained on one output for pointer input")
        output, rect = next(iter(geometry.items()))
        metrics = outputs.get(output, {})
        position, size = metrics.get("logical_position"), metrics.get("logical_size")
        if position is None or size is None:
            raise RuntimeError("COSMIC output geometry is unavailable")
        x, y, width, height = rect
        if min(x, y) < 0 or min(width, height) <= 0 or x + width > size[0] or y + height > size[1]:
            raise RuntimeError("the COSMIC target is not fully inside its output")
        return info.get("identifier"), rect, position, size


def capture(names, title, identifier):
    with Wayland() as connection:
        target, info = target_window(connection, names, title)
        if info["identifier"] != identifier:
            raise RuntimeError("COSMIC capture target changed")
        source_manager = connection.bind(SOURCE, 1)
        source = connection.request(source_manager, 0, "no", (None, target), "ext_image_capture_source_v1")
        manager = connection.bind(CAPTURE, 1)
        session = connection.request(manager, 0, "nou", (None, source, 0), "ext_image_copy_capture_session_v1")
        constraints = {}
        formats = set()
        def session_event(event, args):
            if event == "shm_format":
                formats.add(args[0])
            else:
                constraints[event] = args
        connection.listen(session, session_event)
        connection.wait(lambda: "done" in constraints or "stopped" in constraints)
        if "stopped" in constraints or "buffer_size" not in constraints:
            raise RuntimeError("COSMIC window capture stopped")
        width, height = constraints["buffer_size"]
        if not (0 < width <= 16384 and 0 < height <= 16384 and width * height <= 67_108_864):
            raise RuntimeError("COSMIC window exceeds the screenshot dimension limit")
        # Wayland wl_shm ARGB8888 / XRGB8888 are native-endian. Ignore the alpha channel.
        pixel_format = next((value for value in (1, 0) if value in formats), None)
        if pixel_format is None:
            raise RuntimeError("COSMIC window capture has no supported shared-memory format")
        length = width * height * 4
        shm = connection.bind("wl_shm", 1)
        connection.listen(shm, lambda *_: None)
        with tempfile.TemporaryFile() as memory:
            memory.truncate(length)
            with mmap.mmap(memory.fileno(), length) as pixels:
                pool = connection.request(shm, 0, "nhi", (None, memory.fileno(), length), "wl_shm_pool")
                buffer = connection.request(pool, 0, "niiiiu", (None, 0, width, height, width * 4, pixel_format), "wl_buffer")
                connection.listen(buffer, lambda *_: None)
                frame = connection.request(session, 0, "n", (None,), "ext_image_copy_capture_frame_v1")
                events = {}
                connection.listen(frame, lambda event, args: events.update({event: args}))
                connection.request(frame, 1, "o", (buffer,))
                connection.request(frame, 2, "iiii", (0, 0, width, height))
                connection.request(frame, 3, "", ())
                connection.wait(lambda: "ready" in events or "failed" in events)
                if "failed" in events or events.get("transform", [0]) != [0]:
                    raise RuntimeError("COSMIC window capture failed or returned a rotated buffer")
                rgb = bytearray(width * height * 3)
                rgb[0::3], rgb[1::3], rgb[2::3] = pixels[2::4], pixels[1::4], pixels[0::4]
                return width, height, bytes(rgb)


class RemoteDesktop:
    """A single consented XDG RemoteDesktop transaction; closing releases held input."""

    SERVICE = "org.freedesktop.portal.Desktop"
    PATH = "/org/freedesktop/portal/desktop"
    DESKTOP = "org.freedesktop.portal.RemoteDesktop"
    SCREENCAST = "org.freedesktop.portal.ScreenCast"
    REQUEST = "org.freedesktop.portal.Request"
    SESSION = "org.freedesktop.portal.Session"

    def __init__(self, bus, gio, glib, pointer):
        self.bus, self.gio, self.glib = bus, gio, glib
        self.pointer = pointer
        self.session = None
        self.streams = []
        self.delivery_started = False
        self.owner = self.call("org.freedesktop.DBus", "GetNameOwner", "(s)", (self.SERVICE,), "(s)",
                               "/org/freedesktop/DBus", "org.freedesktop.DBus")[0]
        self.deadline = time.monotonic() + 15

    def call(self, interface, method, signature, values, result=None, path=None, service=None):
        reply = self.bus.call_sync(service or self.owner, path or self.PATH, interface, method,
                                   self.glib.Variant(signature, values) if signature else None,
                                   self.glib.VariantType.new(result) if result else None,
                                   self.gio.DBusCallFlags.NONE, 2000, None)
        return reply.unpack()

    def request(self, interface, method, signature, values, options):
        import uuid
        options = dict(options, handle_token=self.glib.Variant("s", "orca_" + uuid.uuid4().hex))
        responses = {}
        subscription = self.bus.signal_subscribe(
            self.owner, self.REQUEST, "Response", None, None,
            self.gio.DBusSignalFlags.NONE,
            lambda _bus, _sender, path, _interface, _signal, parameters:
                responses.update({path: parameters.unpack()}))
        handle = None
        try:
            handle, = self.call(interface, method, signature, (*values, options), "(o)")
            context = self.glib.MainContext.default()
            while handle not in responses and time.monotonic() < self.deadline:
                while context.pending():
                    context.iteration(False)
                time.sleep(0.02)
            if handle not in responses:
                raise RuntimeError("COSMIC Remote Desktop permission request timed out; answer the desktop prompt")
            response, results = responses.pop(handle)
            if response != 0:
                raise RuntimeError("COSMIC Remote Desktop permission was denied; no input was sent")
            return results
        finally:
            self.bus.signal_unsubscribe(subscription)
            if handle and handle not in responses and time.monotonic() >= self.deadline:
                try:
                    self.call(self.REQUEST, "Close", None, (), path=handle)
                except self.glib.Error:
                    pass

    def __enter__(self):
        import uuid
        variant = self.glib.Variant
        try:
            results = self.request(self.DESKTOP, "CreateSession", "(a{sv})", (),
                                   {"session_handle_token": variant("s", "orca_" + uuid.uuid4().hex)})
            self.session = results["session_handle"]
            devices = 3 if self.pointer else 1
            self.request(self.DESKTOP, "SelectDevices", "(oa{sv})", (self.session,),
                         {"types": variant("u", devices)})
            if self.pointer:
                self.request(self.SCREENCAST, "SelectSources", "(oa{sv})", (self.session,),
                             {"types": variant("u", 1), "multiple": variant("b", False)})
            result = self.request(self.DESKTOP, "Start", "(osa{sv})", (self.session, ""), {})
            if result.get("devices", 0) & devices != devices:
                raise RuntimeError("COSMIC Remote Desktop did not grant the requested input devices")
            self.streams = result.get("streams", [])
            # COSMIC starts its EIS sender lazily on the first Notify call. A no-op warms
            # the connection before sending meaningful input, which otherwise can be dropped.
            if self.pointer:
                self.notify("NotifyPointerMotion", "dd", 0.0, 0.0)
            else:
                self.key(0, False)
            time.sleep(2)
            self.delivery_started = False
            return self
        except BaseException:
            self.close()
            raise

    def close(self):
        if self.session is not None:
            try:
                self.call(self.SESSION, "Close", None, (), path=self.session)
            except self.glib.Error:
                pass
            self.session = None

    def __exit__(self, *_):
        self.close()

    def notify(self, method, signature, *args):
        # The caller cannot know whether a failed D-Bus reply happened before or after delivery.
        self.delivery_started = True
        self.call(self.DESKTOP, method, "(oa{sv}" + signature + ")", (self.session, {}, *args))

    def output_stream(self, position, size):
        if len(self.streams) != 1:
            raise RuntimeError("COSMIC Remote Desktop must share exactly the target window's monitor")
        node, properties = self.streams[0]
        if (properties.get("source_type") != 1 or tuple(properties.get("position", ())) != position
                or tuple(properties.get("size", ())) != size):
            raise RuntimeError("the shared COSMIC monitor does not match the target's logical output geometry")
        return node

    def key(self, keysym, pressed):
        self.notify("NotifyKeyboardKeysym", "iu", keysym, int(pressed))

    def keycode(self, keycode, pressed):
        self.notify("NotifyKeyboardKeycode", "iu", keycode, int(pressed))

    def button(self, button, pressed):
        self.notify("NotifyPointerButton", "iu", button, int(pressed))

    def move(self, stream, point):
        self.notify("NotifyPointerMotionAbsolute", "udd", stream, *point)

    def scroll(self, axis, steps):
        self.notify("NotifyPointerAxisDiscrete", "ui", axis, steps)
