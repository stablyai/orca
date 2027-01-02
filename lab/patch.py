"""Lab switches in the prototype: LAB_NODROP leaves it off, LAB_SPLIT=bytes also cuts the program map into pieces of that size."""
p='src/main/daemon/launch/bun-start-pages.ts'; t=open(p).read()
a="    const calls = loadPageCalls()\n"; assert a in t
t=t.replace(a,"    if (process.env.LAB_NODROP) {\n      return\n    }\n"+a)
b="      calls.madvise(start, length, MADV_DONTNEED)\n"; assert b in t
t=t.replace(b,"      const split = BigInt(process.env.LAB_SPLIT ?? 0)\n      for (let at = split; split && at < length; at += 2n * split) {\n        calls.madvise(start + at, at + split > length ? length - at : split, 16)\n      }\n"+b)
t=t.replace('length, MADV_DONTNEED','length, process.env.LAB_PAGEOUT ? 21 : MADV_DONTNEED')
t=t.replace("dlopen('libc.so.6'","dlopen(process.env.LAB_FAIL === 'library' ? '/nowhere.so' : 'libc.so.6'").replace(': MADV_DONTNEED',': process.env.LAB_FAIL ? 9999 : MADV_DONTNEED').replace('0n, 0n, POSIX_FADV_DONTNEED','0n, 0n, process.env.LAB_FAIL ? 9999 : POSIX_FADV_DONTNEED')
open(p,'w').write(t)
