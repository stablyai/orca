"""Real terminals in a case's daemon, as its own user. Usage: terminals.py <data dir> open | look | type"""
import glob, json, os, re, socket, sys, time, uuid
NAMES = ('fast', 'slow', 'screen', 'idle')
PROGRAMS = {
    # Prints numbered lines and writes down when; a blocked terminal shows as a gap.
    'count.py': '''import sys, time
name, pause = sys.argv[1], float(sys.argv[2])
log = open(name + '.log', 'w', buffering=1)
n = 0
while True:
    n += 1
    print('N%07d' % n, flush=True)
    log.write('%d %.3f\\n' % (n, time.time()))
    time.sleep(pause)
''',
    # A full-screen program: own screen, redraws, reads single keys.
    'screen.py': '''import os, select, sys, termios, time, tty
old = termios.tcgetattr(0); tty.setcbreak(0)
log, keys = open('screen.log', 'w', buffering=1), open('keys.log', 'w', buffering=1)
sys.stdout.write('\\x1b[?1049h\\x1b[2J')
n = 0
while True:
    n += 1
    sys.stdout.write('\\x1b[1;1HFRAME%07d\\x1b[10;5HFULL SCREEN' % n); sys.stdout.flush()
    log.write('%d %.3f\\n' % (n, time.time()))
    if select.select([0], [], [], 0.2)[0]:
        keys.write(os.read(0, 100).decode() + '\\n')
'''}
START = {'fast': 'python3 count.py fast 0.02', 'slow': 'python3 count.py slow 0.2', 'screen': 'python3 screen.py',
         'idle': "seq -f 'BEFORE-%g' 1 200"}

data, command = sys.argv[1], sys.argv[2]
home = os.path.expanduser('~'); os.chdir(home)
path = max(glob.glob(f'{data}/daemon/daemon-v*.sock'), key=lambda p: int(re.search(r'v(\d+)\.sock', p)[1]))
version, token = int(re.search(r'v(\d+)\.sock', path)[1]), open(path[:-4] + 'token').read().strip()
client = str(uuid.uuid4())
def connect(role):
    s = socket.socket(socket.AF_UNIX); s.settimeout(20); s.connect(path); f = s.makefile('rw')
    f.write(json.dumps({'type': 'hello', 'version': version, 'token': token, 'clientId': client, 'role': role}) + '\n'); f.flush()
    hello = json.loads(f.readline()); assert hello.get('ok'), hello
    return f
control, stream = connect('control'), connect('stream')
def ask(kind, payload=None):
    ident = str(uuid.uuid4())
    control.write(json.dumps({'id': ident, 'type': kind, **({'payload': payload} if payload is not None else {})}) + '\n'); control.flush()
    while True:
        answer = json.loads(control.readline())
        if answer.get('id') == ident:
            assert answer.get('ok'), (kind, answer)
            return answer.get('payload') or {}
def snapshot(name):
    shot = ask('getSnapshot', {'sessionId': 'probe-' + name}).get('snapshot') or {}
    return {k: shot.get(k) for k in ('snapshotAnsi', 'scrollbackAnsi', 'scrollbackLines', 'outputSequence')}
def write(name, text):
    ask('write', {'sessionId': 'probe-' + name, 'data': text})

if command == 'open':
    for file, text in PROGRAMS.items():
        open(file, 'w').write(text)
    shells = {}
    for name in NAMES:
        shells[name] = ask('createOrAttach', {'sessionId': 'probe-' + name, 'cols': 80, 'rows': 24, 'cwd': home})['pid']
    time.sleep(2)
    for name in NAMES:
        write(name, START[name] + '\r')
    time.sleep(3)
    out = {'shells': shells}
elif command == 'look':
    out = {'at': time.time(), 'shots': {name: snapshot(name) for name in NAMES},
           'sessions': [{k: s.get(k) for k in ('sessionId', 'pid', 'isAlive')} for s in ask('listSessions')['sessions']]}
else:
    write('screen', 'k')
    write('fast', '\x03'); write('slow', '\x03')
    time.sleep(2)
    for name in ('fast', 'slow', 'idle'):
        write(name, 'echo REACHED-$((6*7))\r')
    time.sleep(3)
    out = {'shots': {name: snapshot(name) for name in NAMES}, 'keys': open('keys.log').read()}
print('TERMINALS ' + json.dumps(out))
