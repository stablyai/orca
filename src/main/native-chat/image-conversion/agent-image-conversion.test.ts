import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import UTIF from 'utif2'
import jpeg from 'jpeg-js'
import { afterEach, describe, expect, it } from 'vitest'
import { tiffToJpeg } from './tiff-to-jpeg'
import { assertIsoMediaBoxesComplete } from './agent-image-conversion'

function solidTiff(width: number, height: number, rgba: [number, number, number, number]) {
  const pixels = new Uint8Array(width * height * 4)
  for (let at = 0; at < pixels.length; at += 4) {
    pixels.set(rgba, at)
  }
  return new Uint8Array(UTIF.encodeImage(pixels, width, height))
}

function box(type: string, payload: number, declared = 8 + payload): Buffer {
  const header = Buffer.alloc(8)
  header.writeUInt32BE(declared, 0)
  header.write(type, 4, 'ascii')
  return Buffer.concat([header, Buffer.alloc(payload)])
}

describe('tiffToJpeg', () => {
  it('fits the long edge to 2000 px, keeps colour and flattens alpha onto white', () => {
    const wide = jpeg.decode(tiffToJpeg(solidTiff(3000, 30, [200, 40, 40, 255])))
    expect([wide.width, wide.height]).toEqual([2000, 20])
    expect(Math.abs(wide.data[0] - 200)).toBeLessThan(8)
    const clear = jpeg.decode(tiffToJpeg(solidTiff(4, 2, [0, 0, 0, 0])))
    expect([clear.width, clear.height]).toEqual([4, 2])
    expect(clear.data[0]).toBeGreaterThan(245)
  })

  it('refuses bytes that are not a TIFF', () => {
    expect(() => tiffToJpeg(new TextEncoder().encode('not an image'))).toThrow()
  })
})

describe('assertIsoMediaBoxesComplete', () => {
  let dir = ''
  afterEach(() => rm(dir, { recursive: true, force: true }))

  it('accepts whole boxes and refuses a box that runs past the end of the file', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'orca-heic-'))
    const whole = Buffer.concat([box('ftyp', 12), box('meta', 40), box('mdat', 100)])
    const file = path.join(dir, 'photo.heic')
    await writeFile(file, whole)
    await expect(assertIsoMediaBoxesComplete(file, whole.length)).resolves.toBeUndefined()
    const truncated = whole.subarray(0, -30)
    await writeFile(file, truncated)
    await expect(assertIsoMediaBoxesComplete(file, truncated.length)).rejects.toThrow(/truncated/)
  })
})
