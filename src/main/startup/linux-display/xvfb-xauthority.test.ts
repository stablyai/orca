import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createVirtualDisplayAuthFile,
  encodeXauthorityFile,
  removeVirtualDisplayAuthFile,
  virtualDisplayAuthPath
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

  it('creates an owner-only 0600 Xauthority file and cleans it up', () => {
    const runtimeDir = mkdtempSync(join(tmpdir(), 'orca-xauth-test-'))
    tempDirs.push(runtimeDir)
    const env = { XDG_RUNTIME_DIR: runtimeDir }

    const filePath = createVirtualDisplayAuthFile(99, env)
    expect(virtualDisplayAuthPath(99, env)).toBe(filePath)
    if (process.platform !== 'win32') {
      expect(statSync(filePath).mode & 0o777).toBe(0o600)
    }

    removeVirtualDisplayAuthFile(filePath)
    expect(virtualDisplayAuthPath(99, env)).toBeNull()
  })
})
