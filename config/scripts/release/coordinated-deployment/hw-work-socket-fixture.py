"""Exercise socket descriptor handoff without loading a unit or starting Orca."""

import os
from pathlib import Path
import selectors
import socket
import subprocess
import sys
import tempfile


HERE = Path(__file__).resolve().parent
GATE = ["/bin/bash", str(HERE / "hw-work-workload-gate.sh")]
CONDITION = (HERE / "hw-work-block-starts.conf").read_text().splitlines()[1]
READY = b"candidate-ready\n"


def candidate(expected_socket):
    assert os.environ["LISTEN_PID"] == str(os.getpid())
    assert os.environ["LISTEN_FDS"] == "1"
    assert os.environ["LISTEN_FDNAMES"] == "hw-work-fixture"
    with socket.socket(fileno=3) as listener:
        assert listener.getsockname() == expected_socket
        assert listener.getsockopt(socket.SOL_SOCKET, socket.SO_ACCEPTCONN) == 1
        with listener.accept()[0] as client:
            client.sendall(READY)
            assert client.recv(1) == b"x"


def run(*args):
    return subprocess.run(args, capture_output=True, timeout=8, check=False)


def activate(root, name, refusal=None):
    address = root / name
    marker = root / "block-starts"
    check = CONDITION.replace("/etc/orca-cutover/block-starts", str(marker))
    with subprocess.Popen(
        [
            "/usr/bin/systemd-socket-activate",
            f"--listen={address}",
            "--fdname=hw-work-fixture",
            *GATE,
            "fixture-candidate",
            str(root),
            "--",
            sys.executable,
            __file__,
            "--candidate",
            str(address),
        ],
        stderr=subprocess.PIPE,
        env={**os.environ, "LC_ALL": "C"},
    ) as service:
        try:
            with selectors.DefaultSelector() as selector:
                selector.register(service.stderr, selectors.EVENT_READ)
                assert selector.select(timeout=5), "activation listener never reported startup"
                log = service.stderr.readline()
                assert b"Listening" in log, log
            with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
                client.settimeout(5)
                client.connect(str(address))
                if refusal is None:
                    assert client.makefile("rb").readline() == READY
                    assert run("/usr/bin/systemd-analyze", "condition", check).returncode != 0
                    blocked = run(*GATE, "run", str(root), "--", "/usr/bin/true")
                    assert blocked.returncode != 0 and b"admission is closed" in blocked.stderr
                    client.sendall(b"x")
            _, log = service.communicate(timeout=5)
            if refusal is None:
                assert service.returncode == 0, log
                assert marker.is_file() and (root / "admission-closed").is_dir()
            else:
                assert service.returncode != 0 and refusal in log, log
        finally:
            if service.poll() is None:
                service.kill()


def rehearse(root):
    activate(root, "open.sock", b"requires closed admission")
    with subprocess.Popen(
        [
            *GATE,
            "run",
            str(root),
            "--",
            sys.executable,
            "-u",
            "-c",
            'import sys; print("ready"); sys.stdin.readline()',
        ],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
    ) as worker:
        try:
            with selectors.DefaultSelector() as selector:
                selector.register(worker.stdout, selectors.EVENT_READ)
                assert selector.select(timeout=5), "enrolled workload never started"
                assert worker.stdout.readline() == b"ready\n"
            result = run(*GATE, "drain", str(root), "1")
            assert result.returncode != 0 and b"did not finish" in result.stderr
            (root / "block-starts").touch()
            activate(root, "busy.sock", b"while work is enrolled")
        finally:
            if worker.poll() is None:
                worker.communicate(b"\n", timeout=5)
        assert worker.returncode == 0

    result = run(*GATE, "drain", str(root), "1")
    assert result.returncode == 0 and b'"participatingJobsDrained":true' in result.stdout
    (root / "block-starts").unlink()
    activate(root, "unblocked.sock", b"requires the restart marker")
    (root / "block-starts").touch()
    activate(root, "candidate.sock")


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--candidate":
        candidate(sys.argv[2])
    else:
        for _ in range(2):
            with tempfile.TemporaryDirectory(prefix="orca-socket-fixture-") as directory:
                rehearse(Path(directory))
        print("Two isolated systemd socket handoffs passed")