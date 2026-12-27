# A full-screen program: redraws on resize, counts keys.
import os, signal, sys, termios, tty, select
f = sys.stdin.fileno(); old = termios.tcgetattr(f); tty.setraw(f); keys = 0
def draw(*_):
    c, r = os.get_terminal_size()
    s = '\x1b[2J\x1b[H' + '\x1b[44;97m' + 'top'.ljust(c) + '\x1b[0m'
    for i in range(2, r): s += f'\x1b[{i};1H\x1b[3{i%8}m|' + f'line {i}'.ljust(c-2) + '|\x1b[0m'
    s += f'\x1b[{r};1Hkeys={keys} size={c}x{r}'
    sys.stdout.write(s); sys.stdout.flush()
signal.signal(signal.SIGWINCH, draw)
sys.stdout.write('\x1b[?1049h\x1b[?25l'); draw()
while True:
    try: r = select.select([f], [], [], 1)[0]
    except InterruptedError: continue
    if r:
        k = os.read(f, 100)
        if b'q' in k: break
        keys += len(k); draw()
sys.stdout.write('\x1b[?25h\x1b[?1049l'); termios.tcsetattr(f, termios.TCSADRAIN, old)
