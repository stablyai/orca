"""Counts presented frames whose terminal area holds almost no text; the control must be found."""
import json, os, shutil, sys
import numpy as np
from PIL import Image
out = sys.argv[1]
d = json.load(open(f'{out}/index.json'))
x, y, w, h = d['box']
rows = []
still = [dict(last=None, gap=0, small=[]) for _ in d['floods']]
before = None
for name, t, width, top in d['index']:
    im = Image.open(f'{out}/frames/{name}').convert('L')
    k = im.width / width
    a = np.asarray(im.crop((int(x * k), int((y + top) * k), int((x + w) * k), int((y + top + h) * k)))).astype(int)
    size = 1e9 if before is None else int((abs(a - before) > 50).sum() / k / k)
    changed = size > 400
    before = a
    for f, s in zip(d['floods'], still):
        if 20 < size <= 400 and f['from'] <= t <= f['to']:
            s['small'].append([round(t - f['from']), size])
        if changed and f['from'] <= t <= f['to']:
            s['gap'] = max(s['gap'], t - s['last']) if s['last'] else 0
            s['last'] = t
    rows.append((name, t, int((abs(a - np.median(a)) > 50).sum() / k / k)))
usual = float(np.median([r[2] for r in rows]))
blank = [r for r in rows if r[2] < usual * 0.1]
control = [[r for r in blank if a - 30 <= r[1] <= b + 100] for a, b in d['control']]
known = {r[0] for c in control for r in c}
real = [r for r in blank if r[0] not in known]
os.makedirs(f'{out}/look')
for r in real[:40] + [c[0] for c in control if c] + rows[len(rows) // 2 : len(rows) // 2 + 2]:
    shutil.copy(f'{out}/frames/{r[0]}', f'{out}/look/{r[2]:06d}-{r[0]}')
shutil.rmtree(f'{out}/frames')
res = dict(presented=len(rows), usualTextPixels=usual, controlFound=[len(c) for c in control], blankPixels=len(real), least=sorted(r[2] for r in rows if r[0] not in known)[:8], real=real[:60],
    floods=[dict(old=f['old'], seen=f['seen'], pixelGap=round(s['gap']), small=s['small'][:40]) for f, s in zip(d['floods'], still)])
json.dump(res, open(f'{out}/pixels.json', 'w'), indent=1)
print(out, json.dumps({k: v for k, v in res.items() if k not in ('real', 'floods')}))
