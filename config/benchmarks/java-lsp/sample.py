"""Sample only JVMs directly owned by the benchmark process."""
import json
import sys
import psutil

owner = psutil.Process(int(sys.argv[1]))
for _ in sys.stdin:
    rows = []
    for child in owner.children():
        try:
            with child.oneshot():
                if child.name().lower() not in ("java", "java.exe"):
                    continue
                cpu = child.cpu_times()
                rows.append({
                    "pid": child.pid,
                    "rssMiB": child.memory_info().rss / (1024 * 1024),
                    "cpuSeconds": cpu.user + cpu.system,
                })
        except psutil.NoSuchProcess:
            continue
    print(json.dumps(rows), flush=True)
