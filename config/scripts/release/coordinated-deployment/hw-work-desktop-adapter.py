#!/usr/bin/python3 -I
"""Translate desktop update requests to the fenced HW-work deployment protocol."""

import fcntl
import json
import os
from pathlib import Path
import re
import runpy
import stat
import subprocess
import sys
import tempfile
import time

TARGET = "HW-work"
ROOT = Path("/var/lib/orca-hw-work-desktop-update")
DRIVER = Path("/usr/local/libexec/orca-hw-work-fenced-deployment")
VERSION = re.compile(r"(0|[1-9][0-9]{0,8})(\.(0|[1-9][0-9]{0,8})){2}")
DEPLOYMENT = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")
DIGEST = re.compile(r"[0-9a-f]{64}")
BOOT_ID = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")
RESTART_EVENTS = (
    "fenceAcquiredNs", "drainedNs", "stopRequestedNs", "incumbentExitedNs",
    "candidateReadyNs", "fenceVerifiedNs",
)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def matches(pattern, value):
    return isinstance(value, str) and pattern.fullmatch(value) is not None


def version_key(version):
    return tuple(map(int, version.split(".")))


def boot_time_ns():
    return time.clock_gettime_ns(time.CLOCK_BOOTTIME)


def process_identity(pid):
    boot_id = Path("/proc/sys/kernel/random/boot_id").read_text().strip()
    try:
        fields = Path(f"/proc/{pid}/stat").read_text().rpartition(") ")[2].split()
    except FileNotFoundError:
        return None
    require(len(fields) > 19, "Could not read Linux process identity")
    if fields[0] in ("Z", "X"):
        return None
    return {"bootId": boot_id, "pid": pid, "startTicks": int(fields[19])}


def valid_process(identity):
    return (
        isinstance(identity, dict) and identity.keys() == {"bootId", "pid", "startTicks"}
        and matches(BOOT_ID, identity["bootId"])
        and type(identity["pid"]) is int and 1 < identity["pid"] < 2**31
        and type(identity["startTicks"]) is int and identity["startTicks"] > 0
    )


def restart_outcome(record, status, evidence):
    incumbent = record.get("incumbentProcess")
    current = status["process"]
    if (
        evidence.get("unchanged") is True and evidence.get("restartProof") is None
        and status["activeVersion"] == record["incumbent"] and current == incumbent
    ):
        return "refused"
    proof = evidence.get("restartProof")
    require(isinstance(proof, dict), "Earlier cutover outcome is unknown: no restart proof")
    require(
        valid_process(incumbent)
        and proof.get("incumbent") == incumbent
        and proof.get("candidate") == current
        and proof.get("deploymentId") == record["deploymentId"]
        and matches(DEPLOYMENT, proof.get("fenceId"))
        and current["bootId"] == incumbent["bootId"]
        and current != incumbent
        and status["activeVersion"] == record["version"]
        and evidence.get("unchanged") is not True
        and proof.get("workComplete") is True
        and proof.get("restartBlockHeldThroughVerification") is True,
        "Restart proof is not bound to the pinned incumbent and healthy candidate",
    )
    timeline = [record.get("intentNs"), *(proof.get(event) for event in RESTART_EVENTS), boot_time_ns()]
    require(
        all(type(value) is int and value > 0 for value in timeline)
        and timeline == sorted(timeline),
        "Restart proof does not cover drain, exit and readiness under one fence",
    )
    ticks_per_second = os.sysconf("SC_CLK_TCK")
    require(
        proof["incumbentExitedNs"] * ticks_per_second // 10**9 <= current["startTicks"]
        <= proof["candidateReadyNs"] * ticks_per_second // 10**9,
        "Candidate process did not start between confirmed exit and readiness",
    )
    require(
        process_identity(incumbent["pid"]) != incumbent
        and process_identity(current["pid"]) == current,
        "Incumbent still exists or the candidate is no longer running",
    )
    return "complete"


def request(args):
    require(len(args) >= 4, "Incomplete request")
    operation, target, deployment, version, *extra = args
    require(target == TARGET and matches(DEPLOYMENT, deployment), "Invalid target or deployment ID")
    require(matches(VERSION, version), "Invalid stable version")
    if operation in ("prepare", "supports"):
        require(not extra, "Unexpected release query arguments")
    else:
        require(operation in ("activate", "verify") and len(extra) == 2, "Invalid operation")
        require(matches(DIGEST, extra[0]) and matches(VERSION, extra[1]), "Invalid artifact pin or incumbent")
    return operation, deployment, version, extra


def persist(path, record):
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as output:
        temporary = Path(output.name)
        try:
            json.dump(record, output)
            output.flush()
            os.fsync(output.fileno())
            temporary.replace(path)
            directory = os.open(path.parent, os.O_DIRECTORY | os.O_RDONLY)
            try:
                os.fsync(directory)
            finally:
                os.close(directory)
        finally:
            temporary.unlink(missing_ok=True)


def transaction(args, root, invoke, observe, compatible):
    operation, deployment, version, extra = request(args)
    path = root / "transaction.json"
    try:
        record = json.loads(path.read_text())
    except FileNotFoundError:
        record = None

    def driver(action, *args, pin=None, identity=(deployment, version)):
        requested_id, requested_version = identity
        result = invoke([action, TARGET, requested_id, requested_version, *args])
        require(
            isinstance(result, dict)
            and result.get("target") == TARGET
            and result.get("deploymentId") == requested_id
            and result.get("version") == requested_version
            and (
                matches(DIGEST, result.get("sha256"))
                or (action == "resolve" and result.get("available") is False)
            )
            and (pin is None or result["sha256"] == pin),
            f"Deployment driver did not confirm the artifact for {action}",
        )
        return result

    def probe(digest, **kwargs):
        status = driver("verify", digest, pin=digest, **kwargs)
        process = status.get("process")
        require(
            status.get("healthy") is True and matches(VERSION, status.get("activeVersion"))
            and valid_process(process) and process_identity(process["pid"]) == process,
            "Could not verify the running release and its Linux process",
        )
        actual = observe()
        require(
            actual["healthy"] is True and actual["activeVersion"] == status["activeVersion"]
            and actual["process"] == process,
            "Deployment driver disagrees with independently observed HW-work runtime",
        )
        return status

    if operation == "supports":
        result = driver("resolve")
        return {
            "target": TARGET, "deploymentId": deployment, "version": version,
            "available": result.get("available") is not False and compatible(version, result["sha256"]),
        }

    if operation == "prepare" and (record is None or record["deploymentId"] != deployment):
        if record is not None and record["state"] == "switching":
            previous = probe(record["sha256"], identity=(record["deploymentId"], record["version"]))
            restart_outcome(record, previous, previous)
        resolved = driver("resolve")
        require(resolved.get("available") is not False, "Server release is not available")
        digest = resolved["sha256"]
        staged = driver("prepare", digest, pin=digest)
        require(staged.get("staged") is True, "Exact server package was not staged")
        require(compatible(version, digest), "Staged release does not support the HW-run socket")
        staged_status = probe(digest)
        active = staged_status["activeVersion"]
        require(version_key(active) <= version_key(version), "Refusing a server downgrade")
        record = {
            "target": TARGET, "deploymentId": deployment, "version": version,
            "sha256": digest, "incumbent": active, "state": "prepared",
            "incumbentProcess": staged_status["process"],
        }
        persist(path, record)

    require(
        record is not None and record["deploymentId"] == deployment and record["version"] == version,
        "No matching prepared transaction",
    )
    digest, incumbent, state = record["sha256"], record["incumbent"], record["state"]
    require(not extra or extra == [digest, incumbent], "Prepared digest or incumbent changed")

    if operation == "activate" and state == "prepared" and incumbent != version:
        revalidated = driver("revalidate", digest, pin=digest)
        before = probe(digest)
        require(
            revalidated.get("staged") is True and before["activeVersion"] == incumbent
            and before["process"] == record.get("incumbentProcess"),
            "Staged package or incumbent process changed",
        )
        require(compatible(version, digest), "Staged release does not support the HW-run socket")
        record = {**record, "state": "switching", "intentNs": boot_time_ns()}
        persist(path, record)
        switched = driver(
            "fenced-cutover", digest, incumbent,
            json.dumps(record["incumbentProcess"], separators=(",", ":")), pin=digest,
        )
        status = probe(digest)
        require(
            switched.get("healthy") is True and switched.get("activeVersion") == status["activeVersion"],
            "Cutover and independent health probe disagree",
        )
        state = restart_outcome(record, status, switched)
        persist(path, {**record, "state": state, "restartProof": switched.get("restartProof")})
    else:
        status = probe(digest)
        if state == "switching":
            # Only the fence owner can recover a receipt lost before our journal write.
            state = restart_outcome(record, status, status)
        elif state == "complete":
            restart_outcome(record, status, record)

    active = status["activeVersion"]
    receipt = {key: record[key] for key in ("target", "deploymentId", "version", "sha256")}
    receipt.update(activeVersion=active, healthy=True)
    if state == "complete" and active == version:
        receipt.update(oldServiceExited=True, restartBlockHeldThroughVerification=True, workPreserved=True)
    same_incumbent = active == incumbent and status["process"] == record.get("incumbentProcess")
    if state == "prepared":
        require(same_incumbent, "Prepared incumbent process changed")
    if state == "refused" and same_incumbent:
        receipt["unchanged"] = True
    if state == "prepared" and same_incumbent:
        receipt["prepared"] = True
    if operation == "prepare":
        require(state == "prepared" and same_incumbent, "Prepared state changed")
        require(driver("revalidate", digest, pin=digest).get("staged") is True, "Package lost its pin")
        require(compatible(version, digest), "Staged release does not support the HW-run socket")
        receipt["staged"] = True
    return receipt


def invoke_driver(args):
    info = DRIVER.stat()
    require(
        stat.S_ISREG(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022,
        "Fenced deployment driver is not trusted",
    )
    result = subprocess.run(
        [str(DRIVER), *args], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
        cwd="/", env={"PATH": "/usr/bin:/bin", "LANG": "C.UTF-8"}, timeout=480, check=True,
    )
    require(len(result.stdout) <= 16384, "Deployment driver returned too much output")
    return json.loads(result.stdout)


def load_worker_probe(*, diagnostic=False):
    companion = Path(__file__).resolve().with_name("hw-work-worker-probe.py")
    if not diagnostic:
        for parent in companion.parents:
            info = parent.stat()
            require(info.st_uid == 0 and not info.st_mode & 0o022, "HW-work adapter directory is not trusted")
    info = companion.lstat()
    require(
        stat.S_ISREG(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022,
        "HW-work worker probe is not trusted",
    )
    return runpy.run_path(str(companion))


def observe_installed_worker(probe):
    try:
        return probe["observe_worker"](process_identity, valid_process)
    except probe["ProbeError"]:
        raise
    except (OSError, KeyError, TypeError, ValueError, AttributeError, subprocess.SubprocessError):
        raise ValueError("Could not read or validate the live HW-work runtime") from None


def main():
    # An SSH forced command parses only validated protocol words, never a shell expression.
    original = os.environ.get("SSH_ORIGINAL_COMMAND")
    if original is None and sys.argv[1:] == ["--probe-worker"]:
        print(json.dumps(observe_installed_worker(load_worker_probe(diagnostic=True))))
        return
    args = original.split() if original is not None else sys.argv[1:]
    operation, *_ = request(args)
    info = ROOT.lstat()
    require(
        stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid() and stat.S_IMODE(info.st_mode) == 0o700,
        "Transaction directory must be private and owned by the update account",
    )
    with (ROOT / "lock").open("rb") as lock:
        mode = fcntl.LOCK_SH if operation in ("verify", "supports") else fcntl.LOCK_EX
        fcntl.flock(lock, mode | fcntl.LOCK_NB)
        probe = load_worker_probe()
        print(json.dumps(transaction(
            args, ROOT, invoke_driver, lambda: observe_installed_worker(probe), probe["staged_hw_run_release"],
        )))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        print(f"HW-work update refused: {error}", file=sys.stderr)
        sys.exit(1)