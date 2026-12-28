#!/usr/bin/env python3
"""LAB ONLY: one line per Mach-O file of a signed app. usage: facts.py <Orca.app>"""
import hashlib, os, re, subprocess, sys
app = sys.argv[1]
MAGIC = {b'\xfe\xed\xfa\xce', b'\xfe\xed\xfa\xcf', b'\xce\xfa\xed\xfe', b'\xcf\xfa\xed\xfe', b'\xca\xfe\xba\xbe'}
run = lambda *a: subprocess.run(a, capture_output=True, text=True)
for d, _, fs in os.walk(app):
    for f in sorted(fs):
        p = os.path.join(d, f)
        if os.path.islink(p) or open(p, 'rb').read(4) not in MAGIC: continue
        t = run('codesign', '-dvvv', p).stderr
        one = lambda k: (re.search(rf'^{k}=(.*)$', t, re.M) or [0, 'none'])[1]
        flags = (re.search(r'flags=(\S+)', t) or [0, 'none'])[1]
        ent = hashlib.sha256(run('codesign', '-d', '--entitlements', '-', '--xml', p).stdout.encode()).hexdigest()[:12]
        ok = run('codesign', '--verify', '--strict', p)
        print(os.path.relpath(p, app), run('lipo', '-archs', p).stdout.strip().replace(' ', '+'), 'x' if os.access(p, os.X_OK) else '-',
              'id=' + one('Identifier'), 'team=' + one('TeamIdentifier'), 'flags=' + flags, 'stamp=' + ('yes' if 'Timestamp=' in t else 'no'),
              'ent=' + ent, 'verify=' + ('ok' if ok.returncode == 0 else ok.stderr.strip()), sep='|')
