import { closeSync, openSync, readFileSync, statfsSync } from 'node:fs'
import { createRequire } from 'node:module'

const MADV_DONTNEED = 4
const POSIX_FADV_DONTNEED = 4
const FUSE_MAGIC = 0x65735546
/** Long enough for the echo, the prompt and a repaint to have mapped their own pages again. */
const EVICT_AFTER_INPUT_MS = 60_000

type PageCalls = {
  madvise(address: bigint, length: bigint, advice: number): number
  posix_fadvise(fd: number, offset: bigint, length: bigint, advice: number): number
}

let evictStartPages: (() => void) | null = null

/**
 * About half of the program pages a Bun daemon holds served only its start. Unmaps them all once it
 * is ready; what it still uses comes back from the page cache without a disk read.
 */
export function releaseBunStartPages(): void {
  if (process.platform !== 'linux' || !('bun' in process.versions)) {
    return
  }
  try {
    // An AppImage mount can vanish under a running daemon, which then can't load a page again.
    if (statfsSync(process.execPath).type === FUSE_MAGIC) {
      return
    }
    const calls = loadPageCalls()
    for (const [start, length] of cleanProgramRanges(readFileSync('/proc/self/smaps', 'utf8'))) {
      calls.madvise(start, length, MADV_DONTNEED)
    }
    evictStartPages = () => {
      const fd = openSync(process.execPath, 'r')
      // The kernel keeps every page that a process still maps.
      calls.posix_fadvise(fd, 0n, 0n, POSIX_FADV_DONTNEED)
      closeSync(fd)
    }
  } catch {
    // Only memory use depends on this.
  }
}

/** Frees the unmapped pages a minute after the first input, so typing never waits for the disk. */
export function noteInputAfterBunStart(): void {
  const evict = evictStartPages
  if (!evict) {
    return
  }
  evictStartPages = null
  setTimeout(() => {
    try {
      evict()
    } catch {
      // As above.
    }
  }, EVICT_AFTER_INPUT_MS).unref()
}

/** Read-only parts of the program without private copies, which could not be read back. */
function cleanProgramRanges(smaps: string): [bigint, bigint][] {
  const ranges: [bigint, bigint][] = []
  for (const block of smaps.split(/\n(?=[0-9a-f]+-[0-9a-f]+ )/)) {
    const match = /^([0-9a-f]+)-([0-9a-f]+) r-[-x]p \S+ \S+ \S+ +(.*)$/m.exec(block)
    if (match?.[3] === process.execPath && /^Anonymous: +0 kB$/m.test(block)) {
      const start = BigInt(`0x${match[1]}`)
      ranges.push([start, BigInt(`0x${match[2]}`) - start])
    }
  }
  return ranges
}

function loadPageCalls(): PageCalls {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bun:ffi is a Bun builtin.
  const { dlopen } = createRequire(import.meta.url)('bun:ffi') as {
    dlopen(path: string, symbols: object): { symbols: PageCalls }
  }
  return dlopen('libc.so.6', {
    madvise: { args: ['u64', 'u64', 'i32'], returns: 'i32' },
    posix_fadvise: { args: ['i32', 'i64', 'i64', 'i32'], returns: 'i32' }
  }).symbols
}
