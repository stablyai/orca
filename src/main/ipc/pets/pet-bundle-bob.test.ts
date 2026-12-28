import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateRawSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  nativeImage: {
    createFromBuffer: vi.fn(() => ({
      isEmpty: () => false,
      getSize: () => ({ width: 64, height: 32 })
    }))
  }
}))

import { applyCodexPetDefaults } from './pet-bundle'
import { buildBundleSprite } from './pet-bundle-sprite-metadata'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-pet-bob-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function writeSheet(): string {
  const w = 64
  const h = 32
  const deflated = deflateRawSync(Buffer.from(new Uint8Array(h * (1 + w * 4))))
  const sheet = join(makeTempDir(), 'sheet.png')
  writeFileSync(sheet, pngBytes(w, h, deflated))
  return sheet
}

function pngBytes(w: number, h: number, idat: Buffer): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(body))
    return Buffer.concat([len, body, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr.writeUInt8(8, 8)
  ihdr.writeUInt8(6, 9)
  const raw: number[] = []
  for (let y = 0; y < h; y++) {
    raw.push(0)
    for (let x = 0; x < w * 4; x++) {
      raw.push(0xff)
    }
  }
  const header = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  return Buffer.concat([
    header,
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0))
  ])
}

function crc32(buf: Buffer): number {
  let c = ~0
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
    }
  }
  return ~c >>> 0
}

describe('manifest bob field', () => {
  it('keeps bob: true through codex default resolution', () => {
    const resolved = applyCodexPetDefaults({ bob: true })
    expect(resolved.bob).toBe(true)
  })

  it('keeps bob: false through codex default resolution', () => {
    const resolved = applyCodexPetDefaults({ bob: false })
    expect(resolved.bob).toBe(false)
  })

  it('adds no bob when the manifest omits it', () => {
    const resolved = applyCodexPetDefaults({})
    expect('bob' in resolved).toBe(false)
  })

  it('carries bob into the sprite metadata', async () => {
    const manifest = applyCodexPetDefaults({
      bob: true,
      frame: { width: 32, height: 32 },
      animations: { idle: { row: 0, frames: 2 } }
    })
    const sprite = await buildBundleSprite(manifest, writeSheet())
    expect(sprite?.bob).toBe(true)
  })
})
