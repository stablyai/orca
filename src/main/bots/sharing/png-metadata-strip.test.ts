import { describe, expect, it } from 'vitest'
import { stripPngMetadata } from './png-metadata-strip'

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function chunk(type: string, data: Buffer = Buffer.alloc(0)): Buffer {
  const header = Buffer.alloc(8)
  header.writeUInt32BE(data.length, 0)
  header.write(type, 4, 'latin1')
  return Buffer.concat([header, data, Buffer.alloc(4)])
}

function ihdr(side: number): Buffer {
  const data = Buffer.alloc(13)
  data.writeUInt32BE(side, 0)
  data.writeUInt32BE(side, 4)
  data[8] = 8
  data[9] = 6
  return chunk('IHDR', data)
}

const IEND = chunk('IEND')

function chunkTypes(png: Buffer): string[] {
  const types: string[] = []
  for (let at = PNG_SIGNATURE.length; at + 12 <= png.length;) {
    const length = png.readUInt32BE(at)
    types.push(png.toString('latin1', at + 4, at + 8))
    at += 12 + length
  }
  return types
}

describe('a shared avatar PNG', () => {
  it('keeps the frames of an animated PNG', () => {
    const apng = Buffer.concat([
      PNG_SIGNATURE,
      ihdr(512),
      chunk('acTL', Buffer.alloc(8)),
      chunk('fcTL', Buffer.alloc(26)),
      chunk('IDAT', Buffer.from([1, 2, 3])),
      chunk('fcTL', Buffer.alloc(26)),
      chunk('fdAT', Buffer.from([4, 5, 6])),
      IEND
    ])

    expect(stripPngMetadata(apng)).toEqual(apng)
    expect(chunkTypes(stripPngMetadata(apng) ?? Buffer.alloc(0))).toEqual([
      'IHDR',
      'acTL',
      'fcTL',
      'IDAT',
      'fcTL',
      'fdAT',
      'IEND'
    ])
  })

  it('drops text and EXIF chunks', () => {
    const png = Buffer.concat([
      PNG_SIGNATURE,
      ihdr(512),
      chunk('tEXt', Buffer.from('Comment\0kept home')),
      chunk('eXIf', Buffer.from([1, 2, 3])),
      chunk('IDAT', Buffer.from([1, 2, 3])),
      IEND
    ])

    expect(stripPngMetadata(png)).toEqual(
      Buffer.concat([PNG_SIGNATURE, ihdr(512), chunk('IDAT', Buffer.from([1, 2, 3])), IEND])
    )
  })

  it('is null when the stream is malformed', () => {
    expect(stripPngMetadata(Buffer.from('not a png'))).toBeNull()
    expect(stripPngMetadata(Buffer.concat([PNG_SIGNATURE, ihdr(512).subarray(0, 20)]))).toBeNull()
    expect(stripPngMetadata(Buffer.concat([PNG_SIGNATURE, ihdr(512)]))).toBeNull()
  })
})
