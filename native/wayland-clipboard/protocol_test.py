import array
import fcntl
import os
import select
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest

def number(value):
    return struct.pack("=I", value)


def string(value):
    encoded = value.encode() + b"\0"
    return number(len(encoded)) + encoded + b"\0" * (-len(encoded) % 4)


class DataControlServer:
    def __init__(self, protocol, selection_event=None):
        self.protocol = protocol
        self.selection_event = selection_event
        self.directory = tempfile.TemporaryDirectory(prefix="orca-clipboard-protocol-")
        self.socket = socket.socket(socket.AF_UNIX)
        self.socket.bind(os.path.join(self.directory.name, "wayland-test"))
        self.socket.listen(1)
        self.socket.settimeout(5)
        self.objects = {1: "display"}
        self.offered = []
        self.source = None
        self.registry = None
        self.device = None
        self.selected = threading.Event()
        self.disconnected = threading.Event()
        self.errors = []
        self.connection = None
        self.lock = threading.Lock()
        self.thread = threading.Thread(target=self.serve, daemon=True)

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, *_args):
        if self.connection:
            try:
                self.connection.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            self.connection.close()
        self.socket.close()
        self.thread.join(6)
        self.directory.cleanup()
        if self.errors:
            raise self.errors[0]

    def environment(self):
        return {**os.environ, "ORCA_BACKGROUND_LAUNCH": "1", "XDG_RUNTIME_DIR": self.directory.name,
                "WAYLAND_DISPLAY": "wayland-test"}

    def send(self, object_id, opcode, body=b"", fd=None):
        packet = number(object_id) + number(((len(body) + 8) << 16) | opcode) + body
        with self.lock:
            if fd is None:
                self.connection.sendall(packet)
            else:
                sent = self.connection.sendmsg([packet], [(socket.SOL_SOCKET, socket.SCM_RIGHTS, array.array("i", [fd]))])
                if sent != len(packet):
                    raise RuntimeError("Partial protocol event")

    def serve(self):
        try:
            self.connection, _address = self.socket.accept()
            buffered = b""
            while True:
                chunk = self.connection.recv(4096)
                if not chunk:
                    break
                buffered += chunk
                while len(buffered) >= 8:
                    object_id, header = struct.unpack("=II", buffered[:8])
                    size, opcode = header >> 16, header & 65535
                    if len(buffered) < size:
                        break
                    self.request(object_id, opcode, buffered[8:size])
                    buffered = buffered[size:]
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as error:
            self.errors.append(error)
        finally:
            self.disconnected.set()

    def request(self, object_id, opcode, body):
        kind = self.objects[object_id]
        if kind == "display" and opcode == 1:
            registry = struct.unpack("=I", body)[0]
            self.registry = registry
            self.objects[registry] = "registry"
            self.send(registry, 0, number(10) + string("wl_seat") + number(1))
            if self.protocol:
                self.send(registry, 0, number(20) + string(self.protocol + "_manager_v1") + number(1))
        elif kind == "display" and opcode == 0:
            callback = struct.unpack("=I", body)[0]
            self.send(callback, 0, number(123))
            self.send(1, 1, number(callback))
        elif kind == "registry":
            interface_length = struct.unpack("=I", body[4:8])[0]
            interface = body[8:8 + interface_length - 1].decode()
            new_id = struct.unpack("=I", body[-4:])[0]
            self.objects[new_id] = "seat" if interface == "wl_seat" else "manager"
        elif kind == "manager":
            new_id = struct.unpack("=I", body[:4])[0]
            self.objects[new_id] = "source" if opcode == 0 else "device"
            if opcode == 1:
                self.device = new_id
        elif kind == "source" and opcode == 0:
            length = struct.unpack("=I", body[:4])[0]
            self.offered.append(body[4:4 + length - 1].decode())
        elif kind == "device" and opcode == 0:
            if len(body) != 4:
                raise RuntimeError("Selection unexpectedly carries an input serial")
            self.source = struct.unpack("=I", body)[0]
            self.selected.set()
            if self.selection_event == "cancelled":
                self.send(self.source, 1)
            elif self.selection_event == "finished":
                self.send(self.device, 2)
            elif self.selection_event == "seat removal":
                self.send(self.registry, 1, number(10))
        elif kind != "source":
            raise RuntimeError(f"Unexpected request {kind}/{opcode}")

    def copy(self, text, extra_env=None, args=()):
        result = subprocess.run([BINARY, *args], input=text, capture_output=True,
                                env={**self.environment(), **(extra_env or {})}, timeout=5)
        if result.returncode == 0 and not self.selected.wait(2):
            raise RuntimeError("Helper exited without publishing a source")
        return result

    def request_paste(self, pipe_size=None, mime="text/plain;charset=utf-8"):
        reader, writer = os.pipe()
        try:
            if pipe_size:
                # Python 3.8 omits this Linux UAPI constant.
                fcntl.fcntl(writer, getattr(fcntl, "F_SETPIPE_SZ", 1031), pipe_size)
            self.send(self.source, 0, string(mime) + number(0), writer)
        finally:
            os.close(writer)
        return reader

    def paste(self, mime="text/plain;charset=utf-8"):
        reader = self.request_paste(mime=mime)
        result = bytearray()
        deadline = time.monotonic() + 3
        try:
            while select.select([reader], [], [], max(0, deadline - time.monotonic()))[0]:
                chunk = os.read(reader, 65536)
                if not chunk:
                    return bytes(result)
                result.extend(chunk)
            raise RuntimeError("Paste did not complete")
        finally:
            os.close(reader)


CHAT_FORMATS = {
    "text/plain": "雪 & <a>\0end".encode(),
    "text/html": '<pre data-orca-chat-attachments="">雪 &amp; &lt;a&gt;\0end</pre>'.encode(),
    "text/uri-list": b"file:///tmp/a%20b\r\nfile:///tmp/c",
    "org.orca.chat-message-copy": b"00000000-0000-4000-8000-000000000001",
}
CHAT_ARGS = ["--chat-message", *(str(len(part)) for part in CHAT_FORMATS.values())]
CHAT_INPUT = b"".join(CHAT_FORMATS.values())


class ClipboardProtocolTests(unittest.TestCase):
    def test_chat_selection_serves_the_requested_format_on_both_protocols(self):
        for protocol in ("ext_data_control", "zwlr_data_control"):
            with self.subTest(protocol=protocol), DataControlServer(protocol) as server:
                self.assertEqual(server.copy(CHAT_INPUT, args=CHAT_ARGS).returncode, 0)
                self.assertTrue(CHAT_FORMATS.keys() <= set(server.offered))
                for mime, expected in CHAT_FORMATS.items():
                    self.assertEqual(server.paste(mime), expected)
                self.assertEqual(server.paste("unoffered-format"), b"")
                server.send(server.source, 1)
                self.assertTrue(server.disconnected.wait(1))

    def test_incomplete_chat_input_never_claims_the_selection(self):
        with DataControlServer("ext_data_control") as server:
            self.assertEqual(server.copy(CHAT_INPUT[:-1], args=CHAT_ARGS).returncode, 65)
            self.assertFalse(server.selected.is_set())

    def test_preserves_bytes_and_serves_repeated_pastes(self):
        text = ("遥か\r\nline two\n" * 20000).encode()
        with DataControlServer("ext_data_control") as server:
            self.assertEqual(server.copy(text).returncode, 0)
            self.assertEqual(server.paste(), text)
            self.assertEqual(server.paste(), text)
            server.send(server.source, 1)


    def test_replacement_during_ack_is_success_but_device_loss_is_failure(self):
        for event, status in (("cancelled", 0), ("finished", 70), ("seat removal", 70)):
            with self.subTest(event=event), DataControlServer("ext_data_control", event) as server:
                self.assertEqual(server.copy(b"copy").returncode, status)
                self.assertTrue(server.disconnected.wait(1))

    def test_owner_startup_failure_reaches_the_parent(self):
        with tempfile.TemporaryDirectory() as directory:
            source = os.path.join(directory, "failed-owner.c")
            library = os.path.join(directory, "failed-owner.so")
            with open(source, "w") as file:
                file.write('''#define _GNU_SOURCE
#include <dlfcn.h>
#include <unistd.h>
pid_t fork(void) {
    pid_t (*actual)(void) = dlsym(RTLD_NEXT, "fork");
    pid_t pid = actual();
    if (pid == 0) _exit(71);
    return pid;
}
''')
            subprocess.run(["cc", "-shared", "-fPIC", source, "-ldl", "-o", library], check=True, timeout=10)
            with DataControlServer("ext_data_control") as server:
                self.assertEqual(server.copy(b"copy", {"LD_PRELOAD": library}).returncode, 71)
                self.assertTrue(server.disconnected.wait(1))


    def test_stalled_receiver_does_not_block_cancellation(self):
        with DataControlServer("ext_data_control") as server:
            self.assertEqual(server.copy(b"x" * 1024 * 1024).returncode, 0)
            stalled = server.request_paste()
            try:
                server.send(server.source, 1)
                self.assertTrue(server.disconnected.wait(1))
            finally:
                os.close(stalled)


    def test_device_finished_and_seat_removal_stop_the_owner(self):
        for event in ("finished", "seat removal"):
            with self.subTest(event=event), DataControlServer("zwlr_data_control") as server:
                self.assertEqual(server.copy(b"copy").returncode, 0)
                if event == "finished":
                    server.send(server.device, 2)
                else:
                    server.send(server.registry, 1, number(10))
                self.assertTrue(server.disconnected.wait(1))



if __name__ == "__main__":
    BINARY = os.path.abspath(sys.argv.pop(1))
    unittest.main()
