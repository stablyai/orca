import { closeSync, openSync, readFileSync, readSync, statfsSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'

const MADV_DONTNEED = 4
const POSIX_FADV_DONTNEED = 4
const PT_LOAD = 1
const PF_W = 2
const PAGE = 4096n
/** ext2/3/4, btrfs and xfs: the disks a page was measured to come back from. */
const LOCAL_DISK_MAGICS = new Set([0xef53, 0x9123683e, 0x58465342])
/** Stays this program when an update replaces the file at its path. */
const PROGRAM = '/proc/self/exe'
/** The first key after a pause runs code no earlier key did; its pages must be mapped again first. */
const PAUSE_MS = 60_000
const EVICT_AFTER_PAUSE_MS = 60_000

type PageCalls = {
  madvise(address: bigint, length: bigint, advice: number): number
  posix_fadvise(fd: number, offset: bigint, length: bigint, advice: number): number
}

let evictStartPages: (() => void) | null = null
let lastInputAt = 0

/**
 * About half of the program pages a Bun daemon holds served only its start. Unmaps them all once it
 * is ready; what it still uses comes back from the page cache without a disk read.
 */
export function releaseBunStartPages(): void {
  if (process.platform !== 'linux' || !('bun' in process.versions)) {
    return
  }
  try {
    // A network or FUSE drive can vanish under a running daemon, which then can't load a page again.
    if (!LOCAL_DISK_MAGICS.has(statfsSync(PROGRAM).type)) {
      return
    }
    const calls = loadPageCalls()
    for (const [start, length] of cleanProgramRanges(readFileSync('/proc/self/smaps', 'utf8'))) {
      calls.madvise(start, length, MADV_DONTNEED)
    }
    lastInputAt = performance.now()
    evictStartPages = () => {
      const fd = openSync(PROGRAM, 'r')
      // The kernel keeps every page that a process still maps.
      calls.posix_fadvise(fd, 0n, 0n, POSIX_FADV_DONTNEED)
      closeSync(fd)
    }
  } catch {
    // Only memory use depends on this.
  }
}

/** Frees the unmapped pages a minute after the first input that followed a pause. */
export function noteInputAfterBunStart(): void {
  const evict = evictStartPages
  if (!evict) {
    return
  }
  const now = performance.now()
  const isAfterPause = now - lastInputAt >= PAUSE_MS
  lastInputAt = now
  if (!isAfterPause) {
    return
  }
  evictStartPages = null
  setTimeout(() => {
    try {
      evict()
    } catch {
      // As above.
    }
  }, EVICT_AFTER_PAUSE_MS).unref()
}

/**
 * Dropping a changed page would lose it. The linker made these segments read-only and relocates
 * nothing in them, Bun never makes them writable, and one with a changed page is skipped whole.
 */
function cleanProgramRanges(smaps: string): [bigint, bigint][] {
  const readOnly = readOnlySegments()
  const inode = String(statSync(PROGRAM).ino)
  const ranges: [bigint, bigint][] = []
  for (const block of smaps.split(/\n(?=[0-9a-f]+-[0-9a-f]+ )/)) {
    const match = /^([0-9a-f]+)-([0-9a-f]+) r-[-x]p ([0-9a-f]+) \S+ (\d+) /.exec(block)
    if (match?.[4] !== inode || !/^Anonymous: +0 kB$/m.test(block)) {
      continue
    }
    const start = BigInt(`0x${match[1]}`)
    const length = BigInt(`0x${match[2]}`) - start
    const offset = BigInt(`0x${match[3]}`)
    if (readOnly.some(([from, to]) => offset >= from && offset + length <= to)) {
      ranges.push([start, length])
    }
  }
  return ranges
}

/** File ranges of the loadable segments without write permission, in whole pages. */
function readOnlySegments(): [bigint, bigint][] {
  const file = openSync(PROGRAM, 'r')
  try {
    const header = Buffer.alloc(64)
    readSync(file, header, 0, 64, 0)
    const size = header.readUInt16LE(54)
    const table = Buffer.alloc(size * header.readUInt16LE(56))
    readSync(file, table, 0, table.length, Number(header.readBigUInt64LE(32)))
    const segments: [bigint, bigint][] = []
    for (let at = 0; at < table.length; at += size) {
      if (table.readUInt32LE(at) === PT_LOAD && !(table.readUInt32LE(at + 4) & PF_W)) {
        const offset = table.readBigUInt64LE(at + 8)
        const end = offset + table.readBigUInt64LE(at + 32)
        const from = (offset / PAGE) * PAGE
        const to = ((end + PAGE - 1n) / PAGE) * PAGE
        const last = segments.at(-1)
        // The kernel shows neighbours with equal permissions as one mapping.
        if (last?.[1] === from) {
          last[1] = to
        } else {
          segments.push([from, to])
        }
      }
    }
    return segments
  } finally {
    closeSync(file)
  }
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
