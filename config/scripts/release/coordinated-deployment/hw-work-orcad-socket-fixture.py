"""Verify a Linux orcad socket handoff without loading or changing installed units."""

import http.client
import json
import os
from pathlib import Path
import selectors
import socket
import subprocess
import sys
import tempfile


HERE = Path(__file__).resolve().parent
GATE = ["/bin/bash", str(HERE / "hw-work-workload-gate.sh")]
LOOPBACK = "127.0.0.1"
TIMEOUT = 30


def launch(root, artifact, listener, host, port, name="orca-websocket"):
    home = root / "home"
    home.mkdir()
    runtime = (artifact / ".runtime-node").read_text().strip()
    node = artifact.parent / "runtimes" / f"node-{runtime}" / "bin/node"
    return subprocess.Popen(
        [
            sys.executable, __file__, "--exec", str(listener.fileno()),
            *GATE, "fixture-candidate", str(root), "--",
            str(node), str(artifact / "orcad-server.js"),
            "--systemd-socket", "--bind", host, "--port", str(port),
            "--no-pairing", "--json",
        ],
        cwd=home,
        env={
            "PATH": os.defpath,
            "LC_ALL": "C",
            "HOME": str(home),
            "ORCA_USER_DATA": str(root / "profile"),
            "ORCA_BACKGROUND_LAUNCH": "1",
            "TMPDIR": str(root),
            "LISTEN_FDS": "1",
            "LISTEN_FDNAMES": name,
        },
        pass_fds=(listener.fileno(),),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )


def run(*args):
    return subprocess.run(args, capture_output=True, timeout=TIMEOUT, check=False)


def tcp_listener():
    listener = socket.socket()
    listener.bind((LOOPBACK, 0))
    listener.listen()
    return listener


def verify_request(port):
    client = http.client.HTTPConnection(LOOPBACK, port, timeout=5)
    try:
        client.request("GET", "/fixture-not-found")
        assert client.getresponse().status == 404
    finally:
        client.close()
    with socket.create_connection((LOOPBACK, port), timeout=5) as client:
        client.sendall(
            b"GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\n"
            b"Connection: Upgrade\r\nSec-WebSocket-Version: 13\r\n"
            b"Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n"
        )
        with client.makefile("rb") as response:
            assert response.readline() == b"HTTP/1.1 101 Switching Protocols\r\n"
            headers = b""
            while (line := response.readline()) not in (b"", b"\r\n"):
                headers += line
            assert b"Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n" in headers


def assert_starts_blocked(root):
    marker = root / "block-starts"
    assert marker.is_file()
    condition = (HERE / "hw-work-block-starts.conf").read_text().splitlines()[1]
    blocked = run("/usr/bin/systemd-analyze", "condition", condition.replace(
        "/etc/orca-cutover/block-starts", str(marker)
    ))
    assert blocked.returncode == 1 and b"failed" in blocked.stderr, blocked.stderr


def verify_handoff(root, artifact):
    with tcp_listener() as listener:
        port = listener.getsockname()[1]
        with launch(root, artifact, listener, LOOPBACK, port) as service:
            try:
                with selectors.DefaultSelector() as selector:
                    selector.register(service.stdout, selectors.EVENT_READ)
                    assert selector.select(timeout=TIMEOUT), "Orca did not report readiness"
                line = service.stdout.readline()
                if not line:
                    _, log = service.communicate(timeout=TIMEOUT)
                    raise AssertionError(log.decode(errors="replace"))
                readiness = json.loads(line)
                endpoint = f"ws://{LOOPBACK}:{port}"
                assert readiness["type"] == "orca_server_ready"
                assert readiness["boundEndpoint"] == endpoint
                assert readiness["pairing"]["available"] is False
                metadata_path = root / "profile" / "orca-runtime.json"
                metadata = json.loads(metadata_path.read_text())
                assert metadata["pid"] == service.pid
                assert {"kind": "websocket", "endpoint": endpoint} in metadata["transports"]
                assert os.readlink(f"/proc/{service.pid}/fd/3") == os.readlink(
                    f"/proc/self/fd/{listener.fileno()}"
                )
                verify_request(port)
                assert_starts_blocked(root)
                service.terminate()
                _, log = service.communicate(timeout=TIMEOUT)
                assert service.returncode == 0, log.decode(errors="replace")
                assert not Path(f"/proc/{service.pid}/fd/3").exists()
            finally:
                if service.poll() is None:
                    service.kill()

        listener.settimeout(5)
        with socket.create_connection((LOOPBACK, port), timeout=5):
            connection, _ = listener.accept()
            connection.close()
        assert_starts_blocked(root)


def verify_refusal(root, artifact, listener, host, port, error, **kwargs):
    with launch(root, artifact, listener, host, port, **kwargs) as service:
        try:
            output, log = service.communicate(timeout=TIMEOUT)
            assert service.returncode == 1 and error in log, log.decode(errors="replace")
            assert not output and not (root / "profile" / "orca-runtime.json").exists()
        finally:
            if service.poll() is None:
                service.kill()


def rehearse(artifact, base):
    def prepare(name):
        root = base / name
        root.mkdir(mode=0o700)
        (root / "block-starts").touch()
        drained = run(*GATE, "drain", str(root), "1")
        assert drained.returncode == 0, drained.stderr
        return root

    verify_handoff(prepare("ok"), artifact)
    mismatch = b"Inherited WebSocket listener does not match"
    with tcp_listener() as listener, socket.socket() as port_guard:
        port_guard.bind((LOOPBACK, 0))
        port = listener.getsockname()[1]
        verify_refusal(prepare("port"), artifact, listener, LOOPBACK,
                       port_guard.getsockname()[1], mismatch)
        verify_refusal(prepare("bind"), artifact, listener, "127.0.0.2", port, mismatch)
        verify_refusal(prepare("name"), artifact, listener, LOOPBACK, port,
                       b"requires one Linux activation descriptor", name="wrong-name")
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as listener:
        listener.bind(str(base / "hw-run.sock"))
        listener.listen()
        verify_refusal(prepare("unix"), artifact, listener, LOOPBACK, port, mismatch)


if __name__ == "__main__":
    if sys.argv[1] == "--exec":
        fd = int(sys.argv[2])
        if fd != 3:
            os.dup2(fd, 3)
            os.close(fd)
        os.environ["LISTEN_PID"] = str(os.getpid())
        os.execv(sys.argv[3], sys.argv[3:])
    else:
        for _ in range(2):
            with tempfile.TemporaryDirectory(prefix="orca-tcp-") as directory:
                rehearse(Path(sys.argv[1]).resolve(), Path(directory))
        print("Two packaged Orca TCP handoffs and four refusal cases per run passed")