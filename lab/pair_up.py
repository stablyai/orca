"""Says which app sets the host up and which one is tested, and how to recognise them: pair_up.py <pairs.json> <home> <mode>"""
import hashlib, json, os, re, shlex, subprocess, sys, tarfile
C, HOME, MODE = json.load(open(sys.argv[1])), sys.argv[2], sys.argv[3]
BUN = MODE.startswith('bun')
sha = lambda b: hashlib.sha256(b).hexdigest()
appdir = lambda b: f'{HOME}/b/{b}/x/opt/Orca'
version = {b: subprocess.check_output(['dpkg-deb', '-f', next(f'{HOME}/b/{b}/deb/{f}' for f in os.listdir(f'{HOME}/b/{b}/deb') if f.endswith('.deb')), 'Version'], text=True).strip().replace('~', '-') for b in {x for a in C['arms'].values() for x in a.values()}}
fixed = lambda b: b != '324'
for b, v in version.items():
    n = subprocess.run(['grep', '-rl', 'coveredThroughSeq', appdir(b) + '/resources/app.asar.unpacked/out/renderer'], capture_output=True, text=True).stdout.count('\n')
    print('app', b, v, 'files with the picture fix', n)
    assert (n > 0) == fixed(b)
    n = subprocess.run(['grep', '-rl', 'takePushedImageEndInside', appdir(b) + '/resources/app.asar.unpacked/out/renderer'], capture_output=True, text=True).stdout.count('\n')
    print('app', b, 'files with the fix of the full queue', n)
    assert (n > 0) == b.startswith('both')
ids = {}
for arm, a in C['arms'].items():
    d = f'{HOME}/pairs/{arm}'
    os.makedirs(d)
    if BUN:
        with tarfile.open(f"{HOME}/b/{a['server']}/server.tar") as t:
            m, = [m for m in t if re.fullmatch(r'[^/]+/orcad/orcad', m.name)]
            file, digest = 'orcad', sha(t.extractfile(m).read())
    else:
        file, digest = 'orcad-server.js', sha(open(appdir(a['server']) + '/resources/orcad-template/orcad-server.js', 'rb').read())
    ids[a['server']] = digest
    if not BUN:
        holds = b'recoveryRepeats' in open(appdir(a['server']) + '/resources/orcad-template/orcad-server.js', 'rb').read()
        print('server', a['server'], 'holds output behind a lost part', holds)
        assert holds == a['server'].startswith('both')
    pair = dict(app=a['app'], server=a['server'], appVersion=version[a['app']], file=file, sha=digest, fixed=fixed(a['server']))
    # Each app gets its own Bun server file, as published or built; nothing is changed in any of them.
    for phase, b in (('setup', a['server']), ('test', a['app'])):
        env = dict(PHASE=phase, REL=f'{HOME}/b/{b}/bun', APPBIN=appdir(b) + '/orca-ide', VERSION=version[b], PAIR=json.dumps(pair))
        open(f'{d}/{phase}', 'w').write(''.join(f'export {k}={shlex.quote(v)}\n' for k, v in env.items()))
    print(arm, json.dumps(pair))
assert len(set(ids.values())) == len(ids), 'two servers are the same program'
json.dump(dict(versions=version, servers=ids), open(HOME + '/out/builds.json', 'w'), indent=1)
