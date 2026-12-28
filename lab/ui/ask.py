"""A million numbered lines with a terminal query after every 90,000; writes how many got their one answer: ask.py <file>
Two kinds in turn: status (ESC[5n) and device attributes (ESC[c), the one that programs wait for."""
import os, re, select, sys, termios, time, tty
fd = sys.stdin.fileno()
old = termios.tcgetattr(fd)
tty.setcbreak(fd)
ANSWER = re.compile(rb'\x1b\[(?:0n|\?[\d;]*c)')
got, asked, sent = b'', [], []
def read(wait):
    global got
    while select.select([fd], [], [], wait)[0]:
        got += os.read(fd, 4096)
        while len(sent) < len(ANSWER.findall(got)):
            sent.append(time.time())
def put(b):
    while b:
        read(0)
        b = b[os.write(1, b[:65536]):]
try:
    for a in range(0, 1000000, 10000):
        put(''.join(f'{i}\n' for i in range(a + 1, a + 10001)).encode())
        if a % 90000 == 80000:
            put(b'\x1b[c' if len(asked) % 2 else b'\x1b[5n')
            asked.append(time.time())
    end = time.time() + 12
    while len(sent) < len(asked) and time.time() < end:
        read(0.05)
    read(1)  # a second answer to one query would come now
finally:
    termios.tcsetattr(fd, termios.TCSADRAIN, old)
rest = ANSWER.sub(b'', got)
late = max([round(1000 * (s - a)) for a, s in zip(asked, sent)], default=-1)
open(sys.argv[1], 'w').write(f'{len(asked)} {len(sent)} {late} {got.count(bytes([27]) + b"[0n")} {rest[:60]!r}')
