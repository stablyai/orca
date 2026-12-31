"""flood.py <plain|rich> <MB/s> <seconds>: runs in the terminal."""
import json
import sys
import time

kind, rate, secs = sys.argv[1], float(sys.argv[2]) * 1e6, float(sys.argv[3])
rich = [
    b''.join(
        b'\x1b[38;2;%d;%d;%dm%c' % (j % 256, (j * 7 + k * 3) % 256, (k * 5) % 256, 65 + (j + k) % 26)
        for k in range(80)
    )
    + b'\x1b[0m\r\n'
    for j in range(64)
]
out = sys.stdout.buffer
start, sent, i = time.time(), 0, 0
json.dump({'start': start * 1000}, open('/tmp/lab-mem/flood.json', 'w'))
while time.time() - start < secs:
    if kind == 'rich':
        block = b''.join(rich[(i + j) % 64] for j in range(12))
        i += 12
    else:
        block = b''.join(
            b'\x1b[3%dmline %09d\x1b[0m the quick brown fox jumps over the lazy dog\r\n' % (j % 8, j)
            for j in range(i, i + 120)
        )
        i += 120
    out.write(block)
    out.flush()
    sent += len(block)
    wait = sent / rate - (time.time() - start)
    if wait > 0.001:
        time.sleep(wait)
end = time.time()
out.write(b'\x1b[0m\r\nFLOOD ENDED %d\r\n' % sent)
out.flush()
json.dump({'start': start * 1000, 'end': end * 1000, 'sent': sent}, open('/tmp/lab-mem/flood.json', 'w'))
