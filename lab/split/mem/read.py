# LAB ONLY. read.py <folder of one session>...   the server's memory by type, see ../MEMORY.md
import glob, json, os, re, sys, tarfile

MB = 1048576


def mappings(text):
    out, name, start = {}, '', 0
    for l in text.splitlines():
        m = re.match(r'([0-9a-f]+)-([0-9a-f]+) (\S+) \S+ (\S+) \d+\s*(.*)', l)
        if m:
            start, end, perm, name = int(m[1], 16), int(m[2], 16), m[3], m[5]
            continue
        m = re.match(r'Private_Dirty:\s+(\d+)', l)
        if m:
            kind = 'brk heap' if name == '[heap]' else 'files' if name.startswith('/') else 'stack' if name == '[stack]' else 'arena' if start % (64 * MB) == 0 and perm == 'rw-p' else 'anon exec' if 'x' in perm else 'anon'
            out[kind] = out.get(kind, 0) + int(m[1]) / 1024
    return out


for folder in sys.argv[1:]:
    t = tarfile.open(os.path.join(folder, 'mem.tgz'))
    F = {os.path.basename(m.name): t.extractfile(m) for m in t.getmembers() if m.isfile() and not m.name.endswith('heapsnapshot')}
    get = lambda n: F[n].read().decode()
    print('##', folder)
    for line in get('asked').splitlines():
        n, what, pid, stage = line.split()
        before, after = mappings(get(f'{n}.before.smaps')), mappings(get(f'{n}.after.smaps'))
        P = [json.loads(get(f)) for f in sorted(F) if re.fullmatch(rf'{n}\.{pid}\.\d+\.json', f)]
        main = next(p for p in P if p['threadId'] == 0)
        print(f'{stage:6} {what:8} private {sum(before.values()):4.0f} -> {sum(after.values()):4.0f} MB', {k: round(v) for k, v in sorted(after.items(), key=lambda q: -q[1])})
        if 'heap' in main['heaps']:
            h = lambda p, k: p['heaps']['heap'][k] / MB
            c = lambda p: (p['heaps']['code']['code_and_metadata_size'] + p['heaps']['code']['bytecode_and_metadata_size']) / MB
            x = get(f'{n}.{pid}.0.xml')
            tail = x[x.rindex('</heap>'):]
            total = int(re.search(r'<system type="current" size="(\d+)"', tail)[1]) / MB
            free = sum(int(q) for q in re.findall(r'<total type="(?:fast|rest)" count="\d+" size="(\d+)"', tail)) / MB
            mmap = int(re.search(r'<total type="mmap" count="\d+" size="(\d+)"', tail)[1]) / MB
            print(f"{'':8}main JS used {h(main, 'used_heap_size'):.0f} of {h(main, 'total_physical_size'):.0f}, code {c(main):.0f} | {len(P) - 1} workers used {sum(h(p, 'used_heap_size') for p in P if p is not main):.0f} of {sum(h(p, 'total_physical_size') for p in P if p is not main):.0f}, code {sum(c(p) for p in P if p is not main):.0f}"
                  f" | glibc in use {total - free + mmap:.0f} (own mappings {mmap:.0f}), free {free:.0f} | outside the heap {sum(h(p, 'external_memory') for p in P):.0f}, V8 malloc {sum(h(p, 'malloced_memory') for p in P):.0f}, SQLite {(main['sqlite'] or 0) / MB:.1f}")
        else:
            j = lambda p, k: p['heaps']['jsc'][k] / MB
            print(f"{'':8}main JS live+garbage {j(main, 'heapSize'):.0f} of {j(main, 'heapCapacity'):.0f}, extra {j(main, 'extraMemorySize'):.0f} | {len(P) - 1} workers {sum(j(p, 'heapSize') for p in P if p is not main):.0f} of {sum(j(p, 'heapCapacity') for p in P if p is not main):.0f}")
    # Hand-backs: falls of 15 MB and more, with the processor time used since the last one.
    rows = [[int(q) for q in l.split()] for l in get('time.log').splitlines() if len(l.split()) == 4]
    last, first = None, rows[0]
    for a, b in zip(rows, rows[1:]):
        cpu = (b[2] + b[3]) / 100
        if a[1] - b[1] > 15 * 1024:
            print(f'  {b[0] - first[0]:5} s: {a[1] / 1024:.0f} -> {b[1] / 1024:.0f} MB, processor time so far {cpu:.0f} s')
    print(f'  end {rows[-1][0] - first[0]} s, processor time {(rows[-1][2] + rows[-1][3]) / 100:.0f} s')
