"""run-unit.py <unit as JSON>: one seed range in a clean environment. Fails unless every seed ran."""
import json
import os
import re
import subprocess
import sys

import escape_check
import name_check

unit = json.loads(sys.argv[1])
root, out = os.environ["TREES"], os.environ["OUT"]
tree, name = f"{root}/{unit['tree']}", unit["name"]
restore = "src/renderer/src/components/terminal-pane/pty-connection/output-restore"
test, log = f"{restore}/zz-chain-{name}.test.ts", f"{out}/chain-{name}.log"
here = os.path.dirname(os.path.abspath(__file__))
fixed = {"name": name_check, "escape": escape_check}
lab = fixed[unit["lab"]].build(open(f"{here}/lab-qp.test.ts").read()) if unit["lab"] in fixed else open(f"{here}/lab-{unit['lab']}.test.ts").read()
gate = "ipc/pty/delivery/pty-hidden-delivery-gate"
if not os.path.exists(f"{tree}/src/main/{gate}.ts"):
    lab = lab.replace(f"main/{gate}", "main/pty/delivery/pty-hidden-delivery-gate")
open(f"{tree}/{test}", "w").write(lab)
home = f"{root}/home-{name}"
os.makedirs(f"{home}/data")
env = dict(PATH=os.environ["PATH"], HOME=home, ORCA_USER_DATA=f"{home}/data", ORCA_USER_DATA_PATH=f"{home}/data", ORCA_BACKGROUND_LAUNCH="1", ORCA_TELEMETRY_DISABLED="1", DO_NOT_TRACK="1")
env |= dict(SEEDS="", FROM=str(unit["start"]), RUNS=str(unit["runs"]), OUTLOG=log, RAWLOG=f"{out}/raw-{name}.jsonl")
for key in "DUMP OLDAPP SETTLE SMALLWIN CAPS XW WQ DELAY UNMARKED NOSEQ NOEXIT NONOTICE SHARD MARKER ONLY".split():
    env[key] = unit["env"].get(key, "")
runner = "config/scripts/test-runtime/execution-policy/run-vitest.mjs"
command = ["timeout", "2400", "node", runner, "run", "--config", "config/vitest.config.ts", test, "--maxWorkers=1"]
with open(f"{out}/chain-{name}.out", "w") as output:
    code = subprocess.run(command, cwd=tree, env=env, stdout=output, stderr=subprocess.STDOUT).returncode
lines = open(log).read().splitlines() if os.path.exists(log) else []
total = [line for line in lines if re.match(rf"TOTAL {unit['runs']} ", line)]
ok = code == 0 and len(total) == 1
print("OK  " if ok else "FAIL", unit["tree"], name, unit["runs"], "exit", code, total[0][:200] if total else "no total", flush=True)
sys.exit(0 if ok else 1)
