"""Runs one Jupyter kernel for Orca in the interpreter that launched this script.

Protocol: one JSON object per line. Orca writes {"op": "execute", "code": ...} and
{"op": "interrupt"} to stdin; this writes {"type": ...} frames to stdout. Closing
stdin shuts the kernel down, so the kernel never outlives Orca. When the kernel
dies this process exits, so its exit is the one death signal Orca watches.
"""

import json
import os
import queue
import sys
import sysconfig
import threading
import traceback

# Frames own the real stdout; anything else writing to fd 1 (imports, C code) lands on stderr.
_frames = os.fdopen(os.dup(1), "wb", buffering=0)
os.dup2(2, 1)
sys.stdout = sys.stderr
_frames_lock = threading.Lock()
BRIDGE_FAILED = object()

OUTPUT_TYPES = {
    "stream",
    "display_data",
    "execute_result",
    "update_display_data",
    "clear_output",
    "error",
}


def send(frame):
    line = (json.dumps(frame) + "\n").encode("utf-8")
    with _frames_lock:
        _frames.write(line)


def externally_managed():
    """PEP 668: pip refuses to install into this interpreter outside a virtual environment."""
    if sys.prefix != getattr(sys, "base_prefix", sys.prefix):
        return False
    return os.path.isfile(os.path.join(sysconfig.get_path("stdlib"), "EXTERNALLY-MANAGED"))


try:
    import ipykernel  # noqa: F401
    from jupyter_client.kernelspec import KernelSpec
    from jupyter_client.manager import KernelManager
except ImportError:
    send({"type": "missing", "externallyManaged": externally_managed()})
    sys.exit(0)


def forward(msg):
    if msg["header"]["msg_type"] in OUTPUT_TYPES:
        send({"type": msg["header"]["msg_type"], "content": msg["content"]})


def execute_all(client, codes):
    while True:
        code = codes.get()
        # allow_stdin=False: input() raises a clear error instead of reading Orca's command pipe.
        reply = client.execute_interactive(code, allow_stdin=False, output_hook=forward)
        content = reply["content"]
        # `obj?` help comes in the reply, not as an output; like Jupyter, show the first page.
        pages = [p for p in content.get("payload") or [] if p.get("source") == "page"]
        if pages and content.get("status") == "ok":
            page = {"data": pages[0].get("data", {}), "metadata": {}}
            send({"type": "display_data", "content": page})
        send(
            {
                "type": "done",
                "status": content.get("status"),
                # Why: ipykernel repeats the last count for a blank cell; Jupyter leaves it unnumbered.
                "execution_count": None if not code.strip() else content.get("execution_count"),
            }
        )


def exit_when_dead(manager, stopping):
    while manager.is_alive():
        if stopping.wait(0.5):
            return
    if stopping.is_set():
        return
    # Exit even if cleanup fails (cleanup_resources is missing before jupyter_client 6.1.5).
    try:
        manager.cleanup_resources()
    finally:
        os._exit(1)


def read_commands(commands):
    for line in sys.stdin.buffer:
        commands.put(line)
    commands.put(None)


def report_thread_failure(commands, run, *args):
    try:
        run(*args)
    except Exception:
        try:
            traceback.print_exc()
        finally:
            commands.put(BRIDGE_FAILED)


def dispatch_commands(manager, commands, codes):
    while True:
        line = commands.get()
        if line is None:
            return 0
        if line is BRIDGE_FAILED:
            return 1
        command = json.loads(line)
        if command["op"] == "execute":
            codes.put(command["code"])
        elif command["op"] == "interrupt":
            manager.interrupt_kernel()


def put_environment_first_on_path():
    """Make `!pip`, `!python` and `%%bash` cells use this environment, as if it were activated."""
    conda = os.path.isdir(os.path.join(sys.prefix, "conda-meta"))
    # Why: outside an environment this folder holds system tools, whose order is the user's choice.
    if sys.prefix == sys.base_prefix and not conda:
        return
    folders = [sysconfig.get_path("scripts")]
    if conda and os.name == "nt":
        # Windows conda keeps python.exe at the environment root, not in Scripts.
        folders.insert(0, sys.prefix)
    os.environ["PATH"] = os.pathsep.join([*folders, os.environ.get("PATH") or os.defpath])


def main():
    put_environment_first_on_path()
    manager = KernelManager()
    # Why: a user-level "python3" kernelspec may point at another interpreter; run this one.
    manager._kernel_spec = KernelSpec(
        argv=[sys.executable, "-m", "ipykernel_launcher", "-f", "{connection_file}"],
        display_name="Python",
        language="python",
    )
    manager.start_kernel()
    client = manager.client()
    client.start_channels()
    try:
        client.wait_for_ready(timeout=60)
    except RuntimeError:
        manager.shutdown_kernel(now=True)
        sys.exit(1)

    commands = queue.Queue()
    codes = queue.Queue()
    stopping = threading.Event()
    threading.Thread(
        target=report_thread_failure, args=(commands, execute_all, client, codes), daemon=True
    ).start()
    threading.Thread(target=exit_when_dead, args=(manager, stopping), daemon=True).start()
    send({"type": "ready"})

    # Let a failed execution wake the owner even while stdin has no more commands.
    threading.Thread(
        target=report_thread_failure, args=(commands, read_commands, commands), daemon=True
    ).start()
    exit_code = 1
    try:
        exit_code = dispatch_commands(manager, commands, codes)
    except Exception:
        traceback.print_exc()
    finally:
        stopping.set()
        try:
            manager.shutdown_kernel(now=True)
        except Exception:
            traceback.print_exc()
            exit_code = 1
        finally:
            os._exit(exit_code)


main()
