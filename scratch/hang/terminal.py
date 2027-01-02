"""Opens one real terminal in a case's daemon, as its own user. Usage: terminal.py <data dir> <command>, or --list for what the daemon holds now."""
import glob, json, re, socket, sys, uuid
data, command = sys.argv[1], sys.argv[2]
path = max(glob.glob(f'{data}/daemon/daemon-v*.sock'), key=lambda p: int(re.search(r'v(\d+)\.sock', p)[1]))
version, token = int(re.search(r'v(\d+)\.sock', path)[1]), open(path[:-4] + 'token').read().strip()
client = str(uuid.uuid4())
def connect(role):
    s = socket.socket(socket.AF_UNIX); s.settimeout(20); s.connect(path); f = s.makefile('rw')
    f.write(json.dumps({'type': 'hello', 'version': version, 'token': token, 'clientId': client, 'role': role}) + '\n'); f.flush()
    hello = json.loads(f.readline()); assert hello.get('ok'), hello
    return f
control, stream = connect('control'), connect('stream')
control.write(json.dumps({'id': 'a', 'type': 'listSessions'} if command == '--list' else {'id': 'a', 'type': 'createOrAttach', 'payload': {'sessionId': 'probe-' + client, 'cols': 80, 'rows': 24, 'command': command}}) + '\n'); control.flush()
while True:
    answer = json.loads(control.readline())
    if answer.get('id') == 'a':
        print(json.dumps(answer)[:4000 if command == '--list' else 400]); break
