"""A million numbered lines with a terminal query after every 30,000, 32 in all: ask4.py <file>. Four kinds in turn, two simple ones and two whose answer depends on the terminal's state:
status (ESC[5n), device attributes (ESC[c), cursor position (ESC[6n), mode 2004 (ESC[?2004$p). Writes per kind how often it was asked and answered, and what else came."""
import json, os, re, select, sys, termios, time, tty
fd = sys.stdin.fileno()
old = termios.tcgetattr(fd)
tty.setcbreak(fd)
ASK = [('status', b'\x1b[5n', rb'\x1b\[0n'), ('attributes', b'\x1b[c', rb'\x1b\[\?[\d;]*c'), ('cursor', b'\x1b[6n', rb'\x1b\[\d+;\d+R'), ('mode', b'\x1b[?2004$p', rb'\x1b\[\?2004;\d\$y')]
ANY = re.compile(b'|'.join(a for _, _, a in ASK))
got, asked = b'', []
def read(wait):
    global got
    while select.select([fd], [], [], wait)[0]:
        got += os.read(fd, 4096)
def put(b):
    while b:
        read(0)
        b = b[os.write(1, b[:65536]):]
try:
    for a in range(0, 1000000, 10000):
        put(''.join(f'{i}\n' for i in range(a + 1, a + 10001)).encode())
        if a % 30000 == 20000 and len(asked) < 32:
            put(ASK[len(asked) % 4][1])
            asked.append(len(asked) % 4)
    end = time.time() + 12
    while len(ANY.findall(got)) < len(asked) and time.time() < end:
        read(0.05)
    read(1)  # a second answer to one query would come now
finally:
    termios.tcsetattr(fd, termios.TCSADRAIN, old)
json.dump(dict(asked={k: asked.count(i) for i, (k, _, _) in enumerate(ASK)}, answered={k: len(re.findall(a, got)) for k, _, a in ASK}, rest=repr(ANY.sub(b'', got)[:80])), open(sys.argv[1], 'w'))
