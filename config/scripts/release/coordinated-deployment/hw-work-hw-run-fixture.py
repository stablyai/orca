"""Compare installed packages using a disposable HW-run socket inherited as fd 0."""

import base64
import http.client
import json
import os
from pathlib import Path
import pwd
import runpy
import shutil
import signal
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time

PROBE = runpy.run_path(str(Path(__file__).with_name("hw-work-worker-probe.py")))
PUBLIC_KEY = bytes.fromhex(
    "302a300506032b6570032100d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a"
)


def wait_for_orca(service, port):
    deadline = time.monotonic() + 15
    while service.poll() is None and time.monotonic() < deadline:
        client = http.client.HTTPConnection("127.0.0.1", port, timeout=0.5)
        try:
            client.request("GET", "/fixture-not-found")
            if client.getresponse().status == 404:
                return
        except (OSError, http.client.HTTPException):
            pass
        finally:
            client.close()
        time.sleep(0.1)
    raise AssertionError(f"Orca did not become HTTP ready (launcher status: {service.poll()})")


def check(version, expected, command=None, *, fd="0"):
    account = pwd.getpwnam("nobody")
    cli = Path("/opt/orca-ide/releases") / version / "opt/Orca/resources/bin/orca-ide"
    with (
        tempfile.TemporaryDirectory(dir="/dev/shm", prefix="orca-hw-run-") as directory,
        tempfile.TemporaryDirectory(dir="/run", prefix="orca-fixture-") as socket_dir,
    ):
        root = Path(directory)
        os.chown(root, account.pw_uid, account.pw_gid)
        key = root / "public.pem"
        key.write_bytes(
            b"-----BEGIN PUBLIC KEY-----\n" + base64.b64encode(PUBLIC_KEY) + b"\n-----END PUBLIC KEY-----\n"
        )
        policy = root / "policy.sqlite"
        with sqlite3.connect(policy) as db:
            db.execute("CREATE TABLE fixture_only (value TEXT)")
        os.chmod(socket_dir, 0o755)
        endpoint = Path(socket_dir) / "fixture.sock"
        with socket.socket() as reserve:
            reserve.bind(("127.0.0.1", 0))
            port = reserve.getsockname()[1]
        env = {
            "PATH": "/usr/bin:/bin", "LANG": "C.UTF-8", "HOME": directory, "TMPDIR": directory,
            "XDG_CONFIG_HOME": str(root / "config"), "XDG_RUNTIME_DIR": directory,
            "ORCA_USER_DATA": str(root / "profile"), "ORCA_BACKGROUND_LAUNCH": "1",
            "DBUS_SESSION_BUS_ADDRESS": f"unix:path={root}/absent-bus",
            "ORCA_HW_RUN_SOCKET_PATH": str(endpoint), "ORCA_HW_RUN_SOCKET_FD": fd,
            "ORCA_HW_RUN_PUBLIC_KEY": str(key), "ORCA_HW_RUN_POLICY_DB": str(policy),
            "ORCA_HW_RUN_JOURNAL_DB": str(root / "jobs.sqlite"),
            "ORCA_HW_RUN_ISSUER": "https://fixture.invalid", "ORCA_HW_RUN_SUBJECT": "fixture",
        }
        with socket.socket(socket.AF_UNIX) as listener:
            listener.bind(str(endpoint))
            endpoint.chmod(0o660)
            listener.listen()
            service = subprocess.Popen(
                [*(command or [str(cli), "serve"]), "--bind", "127.0.0.1", "--port",
                 str(port), "--no-pairing", "--json"],
                cwd=root, env=env, stdin=listener, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                user=account.pw_uid, group=account.pw_gid, extra_groups=[], start_new_session=True,
            )
            try:
                wait_for_orca(service, port)
                try:
                    PROBE["verify_hw_run_listener"](endpoint)
                    challenge = True
                except (TimeoutError, PROBE["ProbeError"]):
                    challenge = False
                assert challenge == expected, (
                    f"{version}: expected challenge={expected}, got {challenge}; "
                    f"isolated journal created={(root / 'jobs.sqlite').exists()}"
                )
                if challenge and command:
                    assert (root / "jobs.sqlite").is_file()
                    with socket.socket(socket.AF_UNIX) as client:
                        client.settimeout(2)
                        client.connect(str(endpoint))
                        with client.makefile("rb") as reader:
                            assert len(json.loads(reader.readline())["challenge"]) == 43
                            client.sendall(b'{"payload":"e30","signature":"' + b'A' * 86 + b'"}\n')
                            assert json.loads(reader.readline()) == {"ok": False}
            finally:
                if service.poll() is None:
                    service.terminate()
                    try:
                        service.wait(timeout=10)
                    except subprocess.TimeoutExpired:
                        os.killpg(service.pid, signal.SIGKILL)
                        service.wait(timeout=5)
                        raise
            assert service.returncode == 0, f"{version}: launcher exit {service.returncode}"
    print(f"{version}: HTTP ready; HW-run protocol challenge={challenge}", flush=True)


if __name__ == "__main__":
    if len(sys.argv) == 1:
        for _ in range(2):
            check("1.4.274", True)
            check("1.4.285", False)
            check("1.4.286", False)
    elif len(sys.argv) == 3 and sys.argv[1] == "--artifact":
        artifact = Path(sys.argv[2]).resolve()
        runtime = "node-" + (artifact / ".runtime-node").read_text().strip()
        with tempfile.TemporaryDirectory(dir="/tmp", prefix="orca-hw-run-artifact-") as directory:
            root = Path(directory)
            root.chmod(0o755)
            copied = root / "orcad"
            shutil.copytree(artifact, copied, symlinks=True)
            bundled_node = root / "runtimes" / runtime
            shutil.copytree(artifact.parent / "runtimes" / runtime, bundled_node, symlinks=True)
            command = [str(bundled_node / "bin/node"), str(copied / "orcad-server.js")]
            for _ in range(2):
                check("packaged orcad", True, command)
                check("packaged orcad (wrong descriptor)", False, command, fd="1")
    else:
        raise SystemExit("usage: hw-work-hw-run-fixture.py [--artifact OUT_ORCAD]")
