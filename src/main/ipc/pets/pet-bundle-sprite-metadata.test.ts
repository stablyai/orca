import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CODEX_PET_ANIMATIONS } from '../../../shared/pets/codex-pet-sprite-defaults'
import { applyCodexPetDefaults } from './pet-bundle'
import { buildBundleSprite } from './pet-bundle-sprite-metadata'

vi.mock('electron', () => ({
  nativeImage: {
    createFromBuffer: () => ({ isEmpty: () => true, getSize: () => ({ width: 0, height: 0 }) })
  }
}))

const tempDirs: string[] = []

/** Minimal VP8X WebP header carrying the sheet dimensions the parser reads. */
function webpHeader(width: number, height: number): Buffer {
  const buffer = Buffer.alloc(30)
  buffer.write('RIFF', 0, 'ascii')
  buffer.writeUInt32LE(22, 4)
  buffer.write('WEBP', 8, 'ascii')
  buffer.write('VP8X', 12, 'ascii')
  buffer.writeUInt32LE(10, 16)
  const data = 20
  for (const [value, offset] of [
    [width - 1, data + 4],
    [height - 1, data + 7]
  ] as const) {
    buffer[offset] = value & 0xff
    buffer[offset + 1] = (value >> 8) & 0xff
    buffer[offset + 2] = (value >> 16) & 0xff
  }
  return buffer
}

function sheetPath(width: number, height: number): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-pet-sheet-'))
  tempDirs.push(dir)
  const path = join(dir, 'spritesheet.webp')
  writeFileSync(path, webpHeader(width, height))
  return path
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('buildBundleSprite v2 look rows', () => {
  it('adds look stills for an 11-row default Codex sheet', async () => {
    const manifest = applyCodexPetDefaults({})
    const sprite = await buildBundleSprite(manifest, sheetPath(1536, 2288))
    expect(sprite?.rows).toBe(11)
    expect(Object.keys(sprite?.animations ?? {})).toHaveLength(25)
    expect(sprite?.animations?.['look-0']).toEqual({ row: 9, startColumn: 0, frames: 1 })
    expect(sprite?.animations?.['look-15']).toEqual({ row: 10, startColumn: 7, frames: 1 })
  })

  it('keeps a 9-row default Codex sheet at the base nine animations', async () => {
    const manifest = applyCodexPetDefaults({})
    const sprite = await buildBundleSprite(manifest, sheetPath(1536, 1872))
    expect(sprite?.rows).toBe(9)
    expect(sprite?.animations).toEqual(CODEX_PET_ANIMATIONS)
  })

  it('synthesizes Codex animations with look stills for frame-only v2 manifests', async () => {
    const sprite = await buildBundleSprite(
      { spritesheetPath: 'spritesheet.webp', frame: { width: 192, height: 208 } },
      sheetPath(1536, 2288)
    )
    expect(Object.keys(sprite?.animations ?? {})).toHaveLength(25)
    expect(sprite?.animations?.idle.row).toBe(0)
  })

  it('leaves frame-only v1 manifests without animations', async () => {
    const sprite = await buildBundleSprite(
      { spritesheetPath: 'spritesheet.webp', frame: { width: 192, height: 208 } },
      sheetPath(1536, 1872)
    )
    expect(sprite?.animations).toBeUndefined()
  })

  it('rejects a look row that is outside a 9-row sheet', async () => {
    const manifest = applyCodexPetDefaults({
      frame: { width: 192, height: 208 },
      animations: { 'look-8': { row: 10, frames: 1, startColumn: 0 } }
    })
    await expect(buildBundleSprite(manifest, sheetPath(1536, 1872))).rejects.toMatchObject({
      failure: { errorCode: 'animationRowOutOfRange' }
    })
  })

  it('rejects a start column that pushes a strip past the sheet width', async () => {
    const manifest = applyCodexPetDefaults({
      frame: { width: 192, height: 208 },
      animations: { 'look-0': { row: 9, frames: 1, startColumn: 8 } }
    })
    await expect(buildBundleSprite(manifest, sheetPath(1536, 2288))).rejects.toMatchObject({
      failure: { errorCode: 'animationTooManyFrames' }
    })
  })

  it('accepts author-defined look stills on a v2 sheet', async () => {
    const manifest = applyCodexPetDefaults({
      frame: { width: 192, height: 208 },
      animations: { 'look-3': { row: 9, frames: 1, startColumn: 3 } }
    })
    const sprite = await buildBundleSprite(manifest, sheetPath(1536, 2288))
    expect(sprite?.animations?.['look-3']).toEqual({ row: 9, frames: 1, startColumn: 3 })
  })
})
