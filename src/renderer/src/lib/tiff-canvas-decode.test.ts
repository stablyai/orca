import { describe, expect, it } from 'vitest'
import { decodeTiffFirstPage } from './tiff-canvas-decode'

const JPEG_TABLES = [0xff, 0xd8, 0xff, 0xc0, 0xff, 0xd9]
// A frame header's body: 8-bit, 1024 x 1024, one component sampled 1x1.
const STRIP = [0xff, 0xd8, 0x00, 0x0b, 0x08, 0x04, 0x00, 0x04, 0x00, 0x01, 0x01, 0x11, 0x00]

/** A little-endian 1x1 gray TIFF whose one JPEG strip follows its JPEGTables. */
function jpegTiff(): ArrayBuffer {
  const SHORT = 3
  const LONG = 4
  const UNDEFINED = 7
  const tablesAt = 8 + 2 + 10 * 12 + 4
  const stripAt = tablesAt + JPEG_TABLES.length
  const entries = [
    [256, SHORT, 1, 1],
    [257, SHORT, 1, 1],
    [258, SHORT, 1, 8],
    [259, SHORT, 1, 7],
    [262, SHORT, 1, 1],
    [273, LONG, 1, stripAt],
    [277, SHORT, 1, 1],
    [278, SHORT, 1, 1],
    [279, LONG, 1, STRIP.length + 2],
    [347, UNDEFINED, JPEG_TABLES.length, tablesAt]
  ]
  const bytes = new Uint8Array(stripAt + STRIP.length + 2)
  const view = new DataView(bytes.buffer)
  bytes.set([0x49, 0x49, 42, 0])
  view.setUint32(4, 8, true)
  view.setUint16(8, entries.length, true)
  for (const [i, [tag, type, count, value]] of entries.entries()) {
    view.setUint16(10 + i * 12, tag, true)
    view.setUint16(12 + i * 12, type, true)
    view.setUint32(14 + i * 12, count, true)
    view.setUint32(18 + i * 12, value, true)
  }
  bytes.set(JPEG_TABLES, tablesAt)
  bytes.set([...STRIP, 0xff, 0xd9], stripAt)
  return bytes.buffer
}

describe('decodeTiffFirstPage', () => {
  it('rejects a JPEG frame over the pixel limit when its header spans JPEGTables and the strip', async () => {
    await expect(decodeTiffFirstPage(jpegTiff(), 1000)).rejects.toThrow(
      'Image is empty or too large'
    )
  })
})
