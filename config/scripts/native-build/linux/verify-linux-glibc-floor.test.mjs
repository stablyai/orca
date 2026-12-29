import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const {
  DESKTOP_GLIBC_FLOOR,
  RISCV64_SLOT_GLIBC_FLOOR,
  findArchViolation,
  floorForBinary,
  ptyProviderCheckApplies,
  readElfMachine
} = require('./verify-linux-glibc-floor.cjs')

// The desktop afterPack scan sees the shipped riscv64 template beside the desktop's own x64/arm64 binaries.

/** A 20-byte little-endian ELF header carrying only e_machine, which is all readElfMachine reads. */
function elfHeader(machine) {
  const header = Buffer.alloc(20)
  header.write('\x7fELF', 0, 'ascii')
  header[4] = 2
  header[5] = 1
  header[6] = 1
  header.writeUInt16LE(2, 16)
  header.writeUInt16LE(machine, 18)
  return header
}

const EM_X86_64 = 0x3e
const EM_RISCV = 0xf3

describe('verify-linux-glibc-floor with an embedded riscv64 slot', () => {
  let dir
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'glibc-floor-'))
    mkdirSync(join(dir, 'linux-riscv64-glibc', 'bin'), { recursive: true })
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('selects the riscv64 slot floor for the declared riscv64 subtree and keeps the caller floor elsewhere', () => {
    const root = '/app/resources/orcad-template/targets'
    expect(
      floorForBinary(
        join(root, 'linux-riscv64-glibc/bin/orca-terminal-host'),
        root,
        DESKTOP_GLIBC_FLOOR
      )
    ).toBe(RISCV64_SLOT_GLIBC_FLOOR)
    expect(
      floorForBinary(
        join(root, 'linux-x64-glibc/bin/orca-terminal-host'),
        root,
        DESKTOP_GLIBC_FLOOR
      )
    ).toBe(DESKTOP_GLIBC_FLOOR)
    expect(floorForBinary('/app/orca', '/app', DESKTOP_GLIBC_FLOOR)).toBe(DESKTOP_GLIBC_FLOOR)
  })

  it('accepts EM_RISCV binaries under the riscv64 deployment-target subtree in an x64 desktop scan', () => {
    const riscv = join(dir, 'linux-riscv64-glibc', 'bin', 'orca-terminal-host')
    writeFileSync(riscv, elfHeader(EM_RISCV))
    expect(readElfMachine(riscv)).toBe(EM_RISCV)
    expect(findArchViolation(riscv, 'x64', dir)).toBeNull()
    // The same bytes outside a declared riscv64 subtree are a packaging mistake for an x64 slice.
    const stray = join(dir, 'orca-terminal-host')
    writeFileSync(stray, elfHeader(EM_RISCV))
    expect(findArchViolation(stray, 'x64', dir)?.actual).toBe('riscv64')
    // An x64 binary inside the riscv64 subtree is wrong the other way.
    const x64 = join(dir, 'linux-riscv64-glibc', 'bin', 'helper')
    writeFileSync(x64, elfHeader(EM_X86_64))
    expect(findArchViolation(x64, 'x64', dir)?.expectedArch).toBe('riscv64')
  })

  it('applies the libc-openpty exception by the binary ELF machine, not the packaging targetArch', () => {
    const riscv = join(dir, 'pty-riscv64.node')
    writeFileSync(riscv, elfHeader(EM_RISCV))
    const x64 = join(dir, 'pty-x64.node')
    writeFileSync(x64, elfHeader(EM_X86_64))
    const unreadable = join(dir, 'not-elf.node')
    writeFileSync(unreadable, 'not an elf')
    expect(ptyProviderCheckApplies(riscv)).toBe(false)
    expect(ptyProviderCheckApplies(x64)).toBe(true)
    expect(ptyProviderCheckApplies(unreadable)).toBe(true)
  })
})
