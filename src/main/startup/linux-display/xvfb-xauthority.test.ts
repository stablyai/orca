import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createVirtualDisplayAuthFile,
  encodeXauthorityFile,
  parseXvfbAuthArgFromCmdline,
  readRunningXvfbAuthPath,
  removeVirtualDisplayAuthFile
} from './xvfb-xauthority'

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('xvfb-xauthority', () => {
  it('encodes FamilyLocal and FamilyWild MIT-MAGIC-COOKIE-1 entries in Xauthority wire format', () => {
    const cookie = Buffer.from('0123456789abcdef0123456789abcdef', 'hex')
    const buf = encodeXauthorityFile(99, 'linux-box', cookie)

    let offset = 0
    const readField = (): Buffer => {
      const len = buf.readUInt16BE(offset)
      offset += 2
      const slice = buf.subarray(offset, offset + len)
      offset += len
      return slice
    }

    // Entry 1: FamilyLocal (0x0100)
    expect(buf.readUInt16BE(offset)).toBe(0x0100)
    offset += 2
    expect(readField().toString('utf8')).toBe('linux-box')
    expect(readField().toString('utf8')).toBe('99')
    expect(readField().toString('utf8')).toBe('MIT-MAGIC-COOKIE-1')
    expect(readField()).toEqual(cookie)

    // Entry 2: FamilyWild (0xffff)
    expect(buf.readUInt16BE(offset)).toBe(0xffff)
    offset += 2
    expect(readField().length).toBe(0)
    expect(readField().toString('utf8')).toBe('99')
    expect(readField().toString('utf8')).toBe('MIT-MAGIC-COOKIE-1')
    expect(readField()).toEqual(cookie)
    expect(offset).toBe(buf.length)
  })

  it('creates unique owner-only 0600 auth files per startup so concurrent starts do not clobber each other', () => {
    const runtimeDir = mkdtempSync(join(tmpdir(), 'orca-xauth-test-'))
    tempDirs.push(runtimeDir)
    const env = { XDG_RUNTIME_DIR: runtimeDir }

    const first = createVirtualDisplayAuthFile(99, env)
    const second = createVirtualDisplayAuthFile(99, env)
    expect(first).not.toBe(second)
    if (process.platform !== 'win32') {
      expect(statSync(first).mode & 0o777).toBe(0o600)
      expect(statSync(second).mode & 0o777).toBe(0o600)
    }

    removeVirtualDisplayAuthFile(first)
    expect(existsSync(first)).toBe(false)
    expect(existsSync(second)).toBe(true)

    removeVirtualDisplayAuthFile(second)
    expect(existsSync(second)).toBe(false)
  })

  it('falls back to a private ephemeral directory when XDG_RUNTIME_DIR is unwritable', () => {
    const blockedParent = mkdtempSync(join(tmpdir(), 'orca-xauth-blocked-'))
    tempDirs.push(blockedParent)
    const fileBlocker = join(blockedParent, 'not-a-dir')
    writeFileSync(fileBlocker, 'block')

    const filePath = createVirtualDisplayAuthFile(99, { XDG_RUNTIME_DIR: fileBlocker })
    const ephemeralDir = dirname(filePath)
    expect(existsSync(filePath)).toBe(true)
    if (process.platform !== 'win32') {
      expect(statSync(ephemeralDir).mode & 0o777).toBe(0o700)
      expect(statSync(filePath).mode & 0o777).toBe(0o600)
    }

    removeVirtualDisplayAuthFile(filePath)
    expect(existsSync(filePath)).toBe(false)
    expect(existsSync(ephemeralDir)).toBe(false)
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'falls back to a private ephemeral directory when the existing auth directory is read-only',
    () => {
      const runtimeDir = mkdtempSync(join(tmpdir(), 'orca-xauth-readonly-'))
      tempDirs.push(runtimeDir)
      const readOnlyDir = join(runtimeDir, 'orca-xvfb')
      mkdirSync(readOnlyDir, { mode: 0o500 })

      const filePath = createVirtualDisplayAuthFile(99, { XDG_RUNTIME_DIR: runtimeDir })
      const ephemeralDir = dirname(filePath)
      expect(ephemeralDir).not.toBe(readOnlyDir)
      expect(statSync(ephemeralDir).mode & 0o777).toBe(0o700)
      expect(statSync(filePath).mode & 0o777).toBe(0o600)

      removeVirtualDisplayAuthFile(filePath)
      expect(existsSync(ephemeralDir)).toBe(false)
    }
  )

  it('parses -auth from /proc cmdline and rejects missing or world-readable auth files', () => {
    const runtimeDir = mkdtempSync(join(tmpdir(), 'orca-xauth-proc-'))
    tempDirs.push(runtimeDir)
    const authPath = createVirtualDisplayAuthFile(99, { XDG_RUNTIME_DIR: runtimeDir })
    const cmdline = Buffer.from(
      ['Xvfb', ':99', '-auth', authPath, '-screen', '0', '1280x1024x24', ''].join('\0')
    )

    expect(parseXvfbAuthArgFromCmdline(cmdline)).toBe(authPath)
    expect(parseXvfbAuthArgFromCmdline(['Xvfb', ':99', '-screen', '0', ''].join('\0'))).toBeNull()
    expect(readRunningXvfbAuthPath(1234, () => cmdline)).toBe(authPath)

    if (process.platform !== 'win32') {
      chmodSync(authPath, 0o644)
      expect(readRunningXvfbAuthPath(1234, () => cmdline)).toBeNull()
    }
    removeVirtualDisplayAuthFile(authPath)
    expect(readRunningXvfbAuthPath(1234, () => cmdline)).toBeNull()
  })
})
