import { describe, expect, it, vi } from 'vitest'
import { encodeOpenInAppIconBytes } from './open-in-app-icon-pick'

vi.mock('electron', () => ({
  app: {},
  dialog: {},
  nativeImage: {},
  BrowserWindow: {}
}))

const VALID_1X1_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC',
  'base64'
)

function makeIcoWithEmbeddedPng(pngBytes: Uint8Array): Uint8Array {
  const header = Buffer.alloc(6 + 16)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(1, 4)
  header[6] = 1
  header[7] = 1
  header.writeUInt16LE(32, 12)
  header.writeUInt32LE(pngBytes.byteLength, 14)
  header.writeUInt32LE(header.byteLength, 18)
  return Buffer.concat([header, pngBytes])
}

describe('encodeOpenInAppIconBytes security boundary', () => {
  it('blocks spoofed or oversized payloads before invoking encoder and accepts valid PNG/ICO icons', () => {
    const encoder = vi.fn(() => VALID_1X1_PNG_BYTES)

    const svgSpoof = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')
    expect(encodeOpenInAppIconBytes(svgSpoof, 'png', 'evil.png', encoder)).toMatchObject({
      ok: false,
      errorCode: 'unsupportedFormat'
    })
    expect(encodeOpenInAppIconBytes(svgSpoof, 'svg', 'evil.svg', encoder)).toMatchObject({
      ok: false,
      errorCode: 'unsupportedFormat'
    })

    const oversizedHeaderPng = Buffer.from(VALID_1X1_PNG_BYTES)
    oversizedHeaderPng.writeUInt32BE(40_000, 16)
    oversizedHeaderPng.writeUInt32BE(40_000, 20)
    expect(encodeOpenInAppIconBytes(oversizedHeaderPng, 'png', 'bomb.png', encoder)).toMatchObject({
      ok: false,
      errorCode: 'undecodable'
    })
    expect(encoder).not.toHaveBeenCalled()

    const validResult = encodeOpenInAppIconBytes(VALID_1X1_PNG_BYTES, 'png', 'app.png', encoder)
    expect(validResult).toEqual({
      dataUrl: `data:image/png;base64,${VALID_1X1_PNG_BYTES.toString('base64')}`,
      fileName: 'app.png'
    })

    const icoBytes = makeIcoWithEmbeddedPng(VALID_1X1_PNG_BYTES)
    const icoResult = encodeOpenInAppIconBytes(icoBytes, '.ICO', 'app.ICO', encoder)
    expect(icoResult).toEqual({
      dataUrl: `data:image/png;base64,${VALID_1X1_PNG_BYTES.toString('base64')}`,
      fileName: 'app.ICO'
    })
  })
})
