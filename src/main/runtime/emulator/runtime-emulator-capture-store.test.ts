import { describe, expect, it } from 'vitest'
import { RuntimeEmulatorCaptureStore } from './runtime-emulator-capture-store'

describe('RuntimeEmulatorCaptureStore', () => {
  it('pages a capture out and releases it at eof', () => {
    const store = new RuntimeEmulatorCaptureStore()
    const { captureId } = store.hold(Buffer.from('abcdef'))

    expect(store.readChunk(captureId, 0, 4)).toMatchObject({ bytesRead: 4, eof: false })
    expect(store.readChunk(captureId, 4, 4)).toMatchObject({ bytesRead: 2, eof: true })
    expect(() => store.readChunk(captureId, 0, 4)).toThrow('emulator_capture_expired')
  })

  it('rejects a read past the end without releasing the capture', () => {
    const store = new RuntimeEmulatorCaptureStore()
    const { captureId } = store.hold(Buffer.from('abcdef'))

    expect(() => store.readChunk(captureId, 7, 4)).toThrow('emulator_capture_offset_out_of_range')
    expect(store.readChunk(captureId, 0, 6)).toMatchObject({ bytesRead: 6, eof: true })
  })
})
