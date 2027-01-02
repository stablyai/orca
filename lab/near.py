"""near.py FILE OUT: another program on a small machine. Uses all of FILE once a second through a mapping; notes time, seconds the pass took, its major faults so far."""
import json, mmap, os, resource, sys, time
f = open(sys.argv[1], 'rb'); m = mmap.mmap(f.fileno(), 0, prot=mmap.PROT_READ); S = []
def go():
    t = time.time(); x = 0
    for i in range(0, len(m), 4096): x ^= m[i]
    S.append((round(t, 2), round(time.time() - t, 3), resource.getrusage(resource.RUSAGE_SELF).ru_majflt)); json.dump(S, open(sys.argv[2] + '.t', 'w')); os.replace(sys.argv[2] + '.t', sys.argv[2])
while True: go(); time.sleep(1)
