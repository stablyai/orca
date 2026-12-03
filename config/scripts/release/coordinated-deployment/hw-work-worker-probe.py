"""Read-only probe for the installed HW-work systemd worker."""

import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import socket
import stat
import struct
import subprocess

UNIT = "orca-worker.service"
CGROUP = f"/system.slice/{UNIT}"
HOME = Path("/var/lib/orca")
PROFILE = HOME / ".config/orca"
RELEASES = Path("/opt/orca-ide/releases")
HW_RUN_SOCKET = Path("/run/hw-run/hw-run.sock")
PROPERTIES = ("ActiveState", "SubState", "MainPID", "InvocationID", "ControlGroup", "User")
ENV = {"PATH": "/usr/bin:/bin", "LANG": "C.UTF-8"}
ARTIFACTS = PROFILE / "orcad-artifacts"


class ProbeError(ValueError):
    pass


def require(condition, message):
    if not condition:
        raise ProbeError(message)


def output(args, *, env=ENV, **identity):
    result = subprocess.run(
        args, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL, timeout=8, check=False, **identity,
    )
    require(result.returncode == 0 and len(result.stdout) <= 256 * 1024, "HW-work probe command failed")
    return result.stdout


def unit_state():
    raw = output(["/usr/bin/systemctl", "--no-pager", "show", UNIT, *[f"--property={p}" for p in PROPERTIES]])
    state = dict(line.split("=", 1) for line in raw.decode().splitlines())
    require(
        state.get("ActiveState") == "active" and state.get("SubState") == "running"
        and state.get("User") == "orca" and state.get("ControlGroup") == CGROUP
        and re.fullmatch("[0-9a-f]{32}", state.get("InvocationID", "")),
        "HW-work worker is not in the expected active systemd invocation",
    )
    return state


def trusted_file(path):
    for parent in path.parents:
        directory = parent.lstat()
        require(
            stat.S_ISDIR(directory.st_mode) and directory.st_uid == 0 and not directory.st_mode & 0o022,
            "HW-work release directory is not root-owned and protected",
        )
    info = path.lstat()
    require(
        stat.S_ISREG(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022,
        "HW-work release file is not root-owned and protected",
    )
    return path


def staged_hw_run_release(version, digest):
    release = RELEASES / version
    try:
        with trusted_file(release / ".orca-ide-ok").open("rb") as marker:
            raw = marker.read(4097)
        if len(raw) > 4096:
            return False
        fields = raw.splitlines()
        entry = trusted_file(release / "opt/Orca/resources/orcad-template/orcad-server.js")
        with entry.open("rb") as file:
            bundle = file.read(64 * 1024 * 1024 + 1)
        if len(bundle) > 64 * 1024 * 1024:
            return False
        # The stager must record the entry-point hash from the verified archive, not the installed tree.
        expected = {
            "version": version,
            "sha256": digest,
            "server_sha256": hashlib.sha256(bundle).hexdigest(),
        }
        return all(
            [line for line in fields if line.startswith(f"{key}=".encode())] == [f"{key}={value}".encode()]
            for key, value in expected.items()
        ) and all(
            hook in bundle for hook in (b"ORCA_HW_RUN_SOCKET_PATH", b"ORCA_HW_RUN_SOCKET_FD")
        )
    except FileNotFoundError:
        return False


def verify_hw_run_listener(endpoint):
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
        client.settimeout(2)
        client.connect(str(endpoint))
        with client.makefile("rb") as reader:
            greeting = reader.readline(256)
        require(
            re.fullmatch(rb'\{"challenge":"[A-Za-z0-9_-]{43}"\}\n', greeting),
            "HW-run listener did not send a protocol challenge",
        )


def check_member(pid, uid):
    root = Path("/proc") / str(pid)
    member = set((root / "cgroup").read_text().splitlines())
    require(
        root.stat().st_uid == uid
        and any(line == f"0::{CGROUP}" or line.startswith(f"0::{CGROUP}/") for line in member),
        "Orca process is not owned by the HW-work worker unit",
    )
    return root


def read_metadata(uid):
    fd = os.open(PROFILE / "orca-runtime.json", os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as file:
        info = os.fstat(file.fileno())
        require(stat.S_ISREG(info.st_mode) and info.st_uid == uid, "Unsafe Orca runtime metadata")
        raw = file.read(65537)
        require(len(raw) <= 65536, "Oversized Orca runtime metadata")
    metadata = json.loads(raw)
    endpoints = [t["endpoint"] for t in metadata["transports"] if t.get("kind") == "unix"]
    require(
        type(metadata.get("pid")) is int and metadata["pid"] > 1
        and isinstance(metadata.get("runtimeId"), str) and bool(metadata["runtimeId"])
        and len(endpoints) == 1 and isinstance(endpoints[0], str) and Path(endpoints[0]).is_absolute(),
        "Orca metadata does not identify a unique local Unix transport",
    )
    return metadata["pid"], metadata["runtimeId"], endpoints[0]


def verify_peer(endpoint, pid, uid):
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
        client.settimeout(2)
        client.connect(endpoint)
        peer_pid, peer_uid, _ = struct.unpack("3i", client.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
    require((peer_pid, peer_uid) == (pid, uid), "Orca Unix socket is served by another process")


def sha256(path, uid):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as file:
        info = os.fstat(file.fileno())
        require(
            stat.S_ISREG(info.st_mode) and info.st_uid == uid and info.st_size <= 128 * 1024 * 1024,
            "Unsafe Orca runtime entry point",
        )
        return hashlib.file_digest(file, "sha256").digest()


def observe_worker(process_identity, valid_process):
    owner = pwd.getpwnam("orca")
    identity = {}
    if os.geteuid() == 0:
        identity = {"user": owner.pw_uid, "group": owner.pw_gid, "extra_groups": []}
    else:
        require(os.geteuid() == owner.pw_uid, "Run the HW-work probe as orca or root")
    state = unit_state()
    main_pid = int(state["MainPID"])
    main = process_identity(main_pid)
    require(valid_process(main), "HW-work launcher no longer runs")
    main_proc = check_member(main_pid, owner.pw_uid)
    exe = Path(os.readlink(main_proc / "exe"))
    part = exe.relative_to(RELEASES).parts
    require(
        len(part) == 4 and tuple(part[1:]) == ("opt", "Orca", "orca-ide")
        and re.fullmatch(r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)", part[0]),
        "HW-work launcher is not running from a stable release directory",
    )
    version = part[0]
    trusted_file(exe)
    resources = exe.parent / "resources"
    cli = trusted_file(resources / "bin/orca-ide")
    pid, runtime_id, endpoint = read_metadata(owner.pw_uid)
    runtime = process_identity(pid)
    require(valid_process(runtime), "Orca runtime no longer runs")
    proc = check_member(pid, owner.pw_uid)
    if pid != main_pid:
        # `orca serve` may supervise the real Node runtime instead of serving RPC itself.
        argv = (proc / "cmdline").read_bytes().split(b"\0", 2)
        require(len(argv) >= 2, "Orca runtime lacks an entry point")
        entry = Path(os.fsdecode(argv[1])).resolve(strict=True)
        runtime_exe = Path(os.readlink(proc / "exe"))
        require(
            runtime_exe.is_relative_to(ARTIFACTS) and runtime_exe.name == "node"
            and entry.is_relative_to(ARTIFACTS) and entry.name == "orcad-server.js"
            and sha256(entry, owner.pw_uid) == sha256(trusted_file(resources / "orcad-template/orcad-server.js"), 0),
            "Running Orca entry point differs from the installed launcher release",
        )
    verify_peer(endpoint, pid, owner.pw_uid)
    response = json.loads(output(
        [str(cli), "status", "--json"], cwd="/",
        env={**ENV, "HOME": str(HOME), "ORCA_USER_DATA": str(PROFILE), "XDG_CONFIG_HOME": str(HOME / ".config")},
        **identity,
    ))
    result = response["result"]
    require(
        response.get("ok") is True and result["target"]["kind"] == "local"
        and result["app"]["running"] is True and result["app"]["pid"] == pid
        and result["runtime"]["reachable"] is True and result["runtime"]["state"] == "ready"
        and result["runtime"]["runtimeId"] == runtime_id and result["runtime"]["appVersion"] == version,
        "Local Orca status did not confirm the same ready release",
    )
    verify_hw_run_listener(HW_RUN_SOCKET)
    verify_peer(endpoint, pid, owner.pw_uid)
    require(
        read_metadata(owner.pw_uid) == (pid, runtime_id, endpoint)
        and unit_state() == state and process_identity(main_pid) == main and process_identity(pid) == runtime,
        "HW-work worker changed during verification",
    )
    return {"activeVersion": version, "healthy": True, "process": runtime, "launcherProcess": main}