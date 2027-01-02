"""On top of patch.py: LAB_UFFD registers the program ranges for asynchronous write protection, which turns fault-around off there. LAB_RANDOM adds MADV_RANDOM."""
p='src/main/daemon/launch/bun-start-pages.ts'; t=open(p).read()
a="    for (const [start, length] of cleanProgramRanges("; assert a in t
t=t.replace(a,"    if (process.env.LAB_UFFD) {\n      noFaultAround()\n    }\n"+a)
b="      calls.madvise(start, length, process.env.LAB_PAGEOUT"; assert b in t
t=t.replace(b,"      if (process.env.LAB_RANDOM) {\n        calls.madvise(start, length, 1)\n      }\n"+b)
t+='''
function noFaultAround(): void {
  const { dlopen, ptr } = createRequire(import.meta.url)('bun:ffi')
  const c = dlopen('libc.so.6', {
    syscall: { args: ['i64', 'i64'], returns: 'i64' },
    ioctl: { args: ['i32', 'u64', 'ptr'], returns: 'i32' }
  }).symbols
  const fd = Number(c.syscall(process.arch === 'arm64' ? 282n : 323n, 0x80001n))
  const api = new BigUint64Array([0xaan, 1n << 15n, 0n])
  const ok = fd >= 0 && c.ioctl(fd, 0xc018aa3fn, ptr(api)) === 0
  let done = 0
  let failed = 0
  if (ok) {
    for (const [start, length] of cleanProgramRanges(readFileSync('/proc/self/smaps', 'utf8'))) {
      const r = new BigUint64Array([start, length, 2n, 0n])
      if (c.ioctl(fd, 0xc020aa00n, ptr(r)) === 0) done++
      else failed++
    }
  }
  process.stderr.write(`LAB_UFFD fd ${fd} api ${ok} registered ${done} failed ${failed}\\n`)
}
'''
t+='''
if (process.env.LAB_EARLY) {
  noFaultAround()
}
'''
t=t.replace("    if (process.env.LAB_NODROP) {\n      return\n    }\n","    if (process.env.LAB_NODROP) {\n      return\n    }\n",1)
open(p,'w').write(t)
e='src/main/daemon/daemon-entry.ts'; s=open(e).read(); open(e,'w').write("import './launch/bun-start-pages'\n"+s)

s=open(p).read(); a="export function releaseBunStartPages(): void {\n"; assert a in s
s=s.replace(a,"export function releaseBunStartPages(): void {\n  const t = performance.now()\n  releaseNow()\n  process.stderr.write(`LAB_MS ${(performance.now() - t).toFixed(2)}\\n`)\n}\n\nfunction releaseNow(): void {\n"); open(p,'w').write(s)
