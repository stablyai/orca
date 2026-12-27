# LAB ONLY. functions.py <base.s> <pr.s>: which functions of two unstripped macOS builds differ, addresses aside.
import collections, re, sys


def load(path):
    out, name = collections.defaultdict(list), None
    for line in open(path, errors='replace'):
        if line.endswith(':\n') and not line[0].isspace():
            name = re.sub(r'17h[0-9a-f]{16}E?', '', line.strip()[:-1])
        elif name and '\t' in line:
            text = line.split('\t', 1)[1].split(' ; ')[0].split('##')[0]
            out[name].append(re.sub(r'17h[0-9a-f]{16}E?', '', re.sub(r'-?(0x)[0-9a-f]+', 'N', text)).strip())
    return out


a, b = load(sys.argv[1]), load(sys.argv[2])
diff = [n for n in sorted(a.keys() | b.keys()) if a.get(n) != b.get(n)]
print(f'{len(a)} and {len(b)} functions, {len(diff)} differ')
for n in diff[:25]:
    x, y = collections.Counter(a.get(n, [])), collections.Counter(b.get(n, []))
    print(' ', n[:150], len(a.get(n, [])), '->', len(b.get(n, [])), 'instructions; only before', sum((x - y).values()), 'only after', sum((y - x).values()))
