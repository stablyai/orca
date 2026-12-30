"""gdb -x table.py on a crash of Node: is the program's own table of library functions whole, and which entry names the function that the crash address belongs to?"""
import re, subprocess
import gdb
exe = gdb.current_progspace().filename
slots = [(int(l.split()[0], 16), l.split()[4]) for l in subprocess.run(['readelf', '-rW', exe], capture_output=True, text=True).stdout.splitlines() if 'R_X86_64_JUMP_SLO' in l]
own = [(int(a, 16), int(b, 16)) for a, b in re.findall(r'^\s*0x(\w+)\s+0x(\w+)\s', gdb.execute('info proc mappings', to_string=True), re.M)]
word = lambda a: int.from_bytes(gdb.selected_inferior().read_memory(a, 8).tobytes(), 'little')
rip, rsp = (int(gdb.parse_and_eval(f'(unsigned long)${r}')) for r in ('rip', 'rsp'))
outside, same = [], []
for a, name in slots:
    v = word(a)
    if not any(lo <= v < hi for lo, hi in own): outside.append(name)
    # A library is loaded at a multiple of 2 MB or 4 KB; the last 21 bits of a function's address are the same in every process that loads it at 2 MB.
    if (v ^ rip) & 0x1fffff == 0: same.append((name, hex(v)))
print('TABLE', len(slots), 'entries, outside the memory of this process:', outside or 'none')
print('TABLE the address of the crash', hex(rip), 'has the same place in the library as', same or 'no entry', '| in own memory:', any(lo <= rip < hi for lo, hi in own))
back = word(rsp)
print('TABLE returns to', hex(back), gdb.execute(f'info symbol {back}', to_string=True).strip())
print('TABLE called by', gdb.execute(f'x/i {back - 5}', to_string=True).strip())
# Proof that the machine mixed up two processes: the call went through an entry of this table, the entry is right and points into this process, and yet the processor went to that function's place in another process.
vdso = {'gettimeofday', 'time', 'clock_gettime', 'getcpu', 'clock_getres'}
called = re.search(r'<([\w.]+)@plt>', gdb.execute(f'x/i {back - 5}', to_string=True))
entry = next((word(a) for a, name in slots if called and name.split('@')[0] == called[1]), None)
right = entry is not None and any(lo <= entry < hi for lo, hi in own)
print('TABLE PROOF', 'yes' if right and not any(lo <= rip < hi for lo, hi in own) and 0 <= (rip & 0x1fffff) - (entry & 0x1fffff) < 4096 and not [n for n in outside if n.split('@')[0] not in vdso] else 'no', 'entry of', called and called[1], entry and hex(entry))
