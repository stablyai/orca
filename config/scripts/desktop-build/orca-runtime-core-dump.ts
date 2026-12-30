import { readFileSync } from 'node:fs'
import process from 'node:process'

type BunFfi = {
  dlopen(
    path: string,
    symbols: { madvise: { args: ['u64', 'u64', 'i32']; returns: 'i32' } }
  ): { symbols: { madvise(address: bigint, length: bigint, advice: number): number } }
}

const MADV_DONTDUMP = 16
const MIN_RESERVATION_BYTES = 128n << 20n
const ANONYMOUS_WRITABLE_MAPPING = /^([0-9a-f]+)-([0-9a-f]+) rw\S* \S+ 00:00 0(?:\s|$)/

/**
 * Bun reserves about 6 GB it never touches; a piped core dump writes all of it, so the parent learns
 * of a crash seconds late. Thread stacks stay in the dump.
 */
export function excludeReservedMemoryFromCoreDumps(): void {
  if (process.platform !== 'linux') {
    return
  }
  try {
    // Static require lets Bun AOT drop bun:ffi on non-Linux (process.platform is constant) without createRequire blocking --trim.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bun:ffi is a Bun builtin.
    const { dlopen } = require('bun:ffi') as BunFfi
    const { madvise } = dlopen('libc.so.6', {
      madvise: { args: ['u64', 'u64', 'i32'], returns: 'i32' }
    }).symbols
    for (const line of readFileSync('/proc/self/maps', 'utf8').split('\n')) {
      const match = ANONYMOUS_WRITABLE_MAPPING.exec(line)
      if (!match) {
        continue
      }
      const start = BigInt(`0x${match[1]}`)
      const length = BigInt(`0x${match[2]}`) - start
      if (length >= MIN_RESERVATION_BYTES) {
        madvise(start, length, MADV_DONTDUMP)
      }
    }
  } catch {
    // Only the speed of a crash report depends on this.
  }
}
