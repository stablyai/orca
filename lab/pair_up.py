"""Puts an app and a server of two builds together, and says how to recognise them: pair_up.py <pairs.json> <home> <mode>"""
import hashlib, io, json, os, re, shlex, subprocess, sys, tarfile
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
ids = {}
for arm, a in C['arms'].items():
    d = f'{HOME}/pairs/{arm}'
    os.makedirs(d + '/rel')
    template = appdir(a['server']) + '/resources/orcad-template'
    # Only the line that names the app changes; the app refuses a server file of another version. The program stays byte for byte the same.
    with tarfile.open(f"{HOME}/b/{a['server']}/server.tar") as t, tarfile.open(d + '/rel/new.tar', 'w', format=t.format) as out:
        for m in t:
            data = t.extractfile(m).read() if m.isreg() else None
            if re.fullmatch(r'[^/]+/VERSION', m.name):
                data, n = re.subn(rb'^orca .*$', b'orca ' + version[a['app']].encode(), data, count=1, flags=re.M)
                assert n == 1
                m.size = len(data)
            if re.fullmatch(r'[^/]+/orcad/orcad', m.name):
                program = sha(data)
            out.addfile(m, io.BytesIO(data) if data is not None else None)
    z = d + '/rel/orca-server-bun-linux-x64.tar.zst'
    subprocess.run(['zstd', '-3', '--check', '-q', d + '/rel/new.tar', '-o', z], check=True)
    open(z + '.sha256', 'w').write(f"{sha(open(z, 'rb').read())}  orca-server-bun-linux-x64.tar.zst\n{sha(open(d + '/rel/new.tar', 'rb').read())}  orca-server-bun-linux-x64.tar\n")
    os.remove(d + '/rel/new.tar')
    file, digest = ('orcad', program) if BUN else ('orcad-server.js', sha(open(template + '/orcad-server.js', 'rb').read()))
    ids[a['server']] = digest
    pair = dict(app=a['app'], server=a['server'], appVersion=version[a['app']], file=file, sha=digest, fixed=fixed(a['server']))
    env = dict(PAIR=json.dumps(pair), TEMPLATE=template, REL=d + '/rel', APPBIN=appdir(a['app']) + '/orca-ide', VERSION=version[a['app']])
    open(d + '/env', 'w').write(''.join(f'export {k}={shlex.quote(v)}\n' for k, v in env.items()))
    print(arm, json.dumps(pair))
assert len(set(ids.values())) == len(ids), 'two servers are the same program'
json.dump(dict(versions=version, servers=ids), open(HOME + '/out/builds.json', 'w'), indent=1)
