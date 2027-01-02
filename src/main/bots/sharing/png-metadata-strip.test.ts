import { describe, expect, it } from 'vitest'
import { stripPngMetadata } from './png-metadata-strip'

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)
  return Buffer.concat([length, Buffer.from(type, 'latin1'), data, Buffer.alloc(4)])
}

function chunkTypes(png: Buffer): string[] {
  const types: string[] = []
  let offset = PNG_SIGNATURE.length
  while (offset + 12 <= png.length) {
    const length = png.readUInt32BE(offset)
    const type = png.toString('latin1', offset + 4, offset + 8)
    types.push(type)
    offset += 12 + length
  }
  return types
}

describe('stripPngMetadata', () => {
  it('keeps APNG animation chunks while dropping text and EXIF metadata', () => {
    const ihdr = Buffer.alloc(13)
    ihdr.writeUInt32BE(512, 0)
    ihdr.writeUInt32BE(512, 4)
    const actl = Buffer.alloc(8)
    actl.writeUInt32BE(2, 0)
    const fctl = Buffer.alloc(26)
    const fdat = Buffer.from([0, 0, 0, 2, 0x78, 0x9c])
    const apng = Buffer.concat([
      PNG_SIGNATURE,
      chunk('IHDR', ihdr),
      chunk('tEXt', Buffer.from('Software\0secret-tool')),
      chunk('eXIf', Buffer.from('Exif\0\0')),
      chunk('acTL', actl),
      chunk('fcTL', fctl),
      chunk('IDAT', Buffer.from([0x78, 0x9c])),
      chunk('tIME', Buffer.alloc(7)),
      chunk('fcTL', fctl),
      chunk('fdAT', fdat),
      chunk('IEND', Buffer.alloc(0))
    ])

    const stripped = stripPngMetadata(apng)
    expect(stripped).not.toBeNull()
    expect(chunkTypes(stripped!)).toEqual(['IHDR', 'acTL', 'fcTL', 'IDAT', 'fcTL', 'fdAT', 'IEND'])
  })

  it('returns null for truncated or non-PNG input', () => {
    expect(stripPngMetadata(Buffer.from('GIF89a'))).toBeNull()
    expect(stripPngMetadata(Buffer.concat([PNG_SIGNATURE, Buffer.from([0, 0, 0, 20])]))).toBeNull()
  })
})
