import { mkdtemp, open, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { readWindowsClipboardImageFileAsPng } from './clipboard-windows-image-file'

const SOI = [0xff, 0xd8]
const SOF0_640X480_THEN_EOI = [
  0xff, 0xc0, 0x00, 0x0b, 0x08, 0x01, 0xe0, 0x02, 0x80, 0x01, 0x01, 0x11, 0x00, 0xff, 0xd9
]

function jpegWithMetadataBeforeFrame(metadataBytes: number): Buffer {
  const segments = [Buffer.from(SOI)]
  for (let left = metadataBytes; left > 0; left -= 65_533) {
    const app2 = Buffer.alloc(4 + Math.min(left, 65_533))
    app2.writeUInt16BE(0xffe2, 0)
    app2.writeUInt16BE(app2.byteLength - 2, 2)
    segments.push(app2)
  }
  segments.push(Buffer.from(SOF0_640X480_THEN_EOI))
  return Buffer.concat(segments)
}

it('decodes a copied JPEG whose metadata puts the frame header past 1 MiB', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-clipboard-jpeg-'))
  try {
    const filePath = join(dir, 'portrait.jpg')
    const jpeg = jpegWithMetadataBeforeFrame(1_400_000)
    await writeFile(filePath, jpeg)
    const decodedByteLengths: number[] = []

    await readWindowsClipboardImageFileAsPng(
      {
        fileNameW: Buffer.from('C:\\Photos\\portrait.jpg\0', 'utf16le'),
        shellIdListArray: Buffer.alloc(0)
      },
      {
        openFile: () => open(filePath, 'r'),
        createImageFromBuffer: (buffer) => {
          decodedByteLengths.push(buffer.byteLength)
          throw new Error('Electron cannot decode under vitest')
        }
      }
    )

    expect(decodedByteLengths).toEqual([jpeg.byteLength])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
