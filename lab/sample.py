"""sample.py PID OUT: every 0.1 s what the starting app could see of its child: bytes read, major faults, processor ms, state."""
import json, sys, time
pid, out = sys.argv[1:]; t0 = time.time(); S = []
while time.time() - t0 < 90:
    try:
        s = open(f'/proc/{pid}/stat').read().rsplit(')', 1)[1].split()
        rb = int(next(l for l in open(f'/proc/{pid}/io') if l.startswith('read_bytes')).split()[1])
    except (OSError, StopIteration): break
    S.append((round(time.time() - t0, 2), rb, int(s[9]), (int(s[11]) + int(s[12])) * 10, s[0])); time.sleep(.1)
json.dump(S, open(out, 'w'))
