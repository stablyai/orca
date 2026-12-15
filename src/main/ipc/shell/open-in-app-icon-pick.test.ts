import { describe, expect, it, vi } from 'vitest'
import { OPEN_IN_APP_ICON_MAX_UPLOAD_BYTES } from '../../../shared/editor/launch/open-in-applications'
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

const VALID_1X1_VP8L_WEBP_BYTES = Buffer.from(
  'UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=',
  'base64'
)

function writeUint24Le(buffer: Buffer, offset: number, value: number): void {
  buffer[offset] = value & 0xff
  buffer[offset + 1] = (value >> 8) & 0xff
  buffer[offset + 2] = (value >> 16) & 0xff
}

function makeWebpVp8x(width: number, height: number): Uint8Array {
  const buffer = Buffer.alloc(30)
  buffer.write('RIFF', 0, 'ascii')
  buffer.writeUInt32LE(buffer.byteLength - 8, 4)
  buffer.write('WEBP', 8, 'ascii')
  buffer.write('VP8X', 12, 'ascii')
  buffer.writeUInt32LE(10, 16)
  writeUint24Le(buffer, 24, width - 1)
  writeUint24Le(buffer, 27, height - 1)
  return buffer
}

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

  it('hands off validated desktop WebP bytes when native encoder cannot decode WebP, while rejecting spoofed, oversized, or non-WebP failures', () => {
    const nullEncoder = vi.fn(() => null)

    const webpResult = encodeOpenInAppIconBytes(
      VALID_1X1_VP8L_WEBP_BYTES,
      'webp',
      'app.webp',
      nullEncoder
    )
    expect(webpResult).toEqual({
      pendingImage: { bytes: Uint8Array.from(VALID_1X1_VP8L_WEBP_BYTES), mimeType: 'image/webp' },
      fileName: 'app.webp'
    })

    const pngNullResult = encodeOpenInAppIconBytes(
      VALID_1X1_PNG_BYTES,
      'png',
      'app.png',
      nullEncoder
    )
    expect(pngNullResult).toMatchObject({ ok: false, errorCode: 'undecodable' })

    const uncalledEncoder = vi.fn(() => VALID_1X1_PNG_BYTES)
    const svgSpoof = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')
    expect(encodeOpenInAppIconBytes(svgSpoof, 'webp', 'evil.webp', uncalledEncoder)).toMatchObject({
      ok: false,
      errorCode: 'unsupportedFormat'
    })

    const oversizedWebp = makeWebpVp8x(40_000, 40_000)
    expect(
      encodeOpenInAppIconBytes(oversizedWebp, 'webp', 'bomb.webp', uncalledEncoder)
    ).toMatchObject({
      ok: false,
      errorCode: 'undecodable'
    })

    const tooLargePayload = new Uint8Array(OPEN_IN_APP_ICON_MAX_UPLOAD_BYTES + 1)
    tooLargePayload.set(VALID_1X1_VP8L_WEBP_BYTES, 0)
    expect(
      encodeOpenInAppIconBytes(tooLargePayload, 'webp', 'huge.webp', uncalledEncoder)
    ).toMatchObject({
      ok: false,
      errorCode: 'tooLarge'
    })
    expect(uncalledEncoder).not.toHaveBeenCalled()
  })
})
