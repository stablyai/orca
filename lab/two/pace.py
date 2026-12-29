import sys, time, os
if sys.argv[1] == 'steady':
    # A hundred lines a second, one by one, so that every line stays in the history.
    t0 = time.monotonic()
    for k, x in enumerate(range(int(sys.argv[2]), 1000001)):
        sys.stdout.write(f'{x}\n'); sys.stdout.flush()
        d = t0 + (k + 1) / 100 - time.monotonic()
        if d > 0: time.sleep(d)
    sys.exit()
rate = float(sys.argv[1]) * 1e6
out, t0, sent, i = sys.stdout.buffer, time.monotonic(), 0, 1
while i <= 1000000:
    n = min(1000000, i + 1999)
    b = ''.join(f'{x}\n' for x in range(i, n + 1)).encode()
    out.write(b); out.flush(); sent += len(b); i = n + 1
    d = t0 + sent / rate - time.monotonic()
    if d > 0: time.sleep(d)
