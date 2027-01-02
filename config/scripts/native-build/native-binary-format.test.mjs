import { describe, expect, it } from 'vitest'
import { verifyNativeBinaryFormat } from './native-binary-format.mjs'
import glibcFloor from './linux/verify-linux-glibc-floor.cjs'

/** A 64-bit little-endian ELF executable header with no program headers; `machine` is e_machine. */
function elfHeader(machine, { type = 2, entry = 0n } = {}) {
  const buffer = Buffer.alloc(64)
  buffer.write('\x7fELF', 0, 'latin1')
  buffer[4] = 2
  buffer[5] = 1
  buffer.writeUInt16LE(type, 16)
  buffer.writeUInt16LE(machine, 18)
  buffer.writeBigUInt64LE(entry, 24)
  buffer.writeUInt16LE(64, 52)
  buffer.writeUInt16LE(56, 54)
  return buffer
}

describe('riscv64 ELF recognition', () => {
  it('accepts EM_RISCV executables and shared objects for linux/riscv64', () => {
    expect(() =>
      verifyNativeBinaryFormat(elfHeader(243), 'linux', 'riscv64', { libc: 'glibc' })
    ).not.toThrow()
    expect(() =>
      verifyNativeBinaryFormat(elfHeader(243, { type: 3, entry: 0x1000n }), 'linux', 'riscv64')
    ).not.toThrow()
  })

  it('rejects x86_64 and aarch64 binaries presented as riscv64', () => {
    expect(() => verifyNativeBinaryFormat(elfHeader(62), 'linux', 'riscv64')).toThrow(
      'ELF machine mismatch'
    )
    expect(() => verifyNativeBinaryFormat(elfHeader(183), 'linux', 'riscv64')).toThrow(
      'expected 243'
    )
  })

  it('is wired into the glibc floor arch tables', () => {
    expect(glibcFloor.ELF_MACHINE_BY_ARCH.riscv64).toBe(243)
    expect(glibcFloor.declaredArchFromPath('ripgrep/linux-riscv64/rg')).toBe('riscv64')
    expect(glibcFloor.RISCV64_SLOT_GLIBC_FLOOR.families[0].floor).toEqual([2, 38])
  })
})
