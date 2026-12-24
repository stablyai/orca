import { describe, expect, it } from 'vitest'
import { EmulatorCaptureStore } from './emulator-capture-store'

describe('EmulatorCaptureStore', () => {
  it('pages a capture out and releases it at eof', () => {
    const store = new EmulatorCaptureStore()
    const { captureId } = store.hold(Buffer.from('abcdef'))

    expect(store.readChunk(captureId, 0, 4)).toMatchObject({ bytesRead: 4, eof: false })
    expect(store.readChunk(captureId, 4, 4)).toMatchObject({ bytesRead: 2, eof: true })
    expect(() => store.readChunk(captureId, 0, 4)).toThrow('no longer available')
  })

  it('rejects a read past the end without releasing the capture', () => {
    const store = new EmulatorCaptureStore()
    const { captureId } = store.hold(Buffer.from('abcdef'))

    expect(() => store.readChunk(captureId, 7, 4)).toThrow('past the end')
    expect(store.readChunk(captureId, 0, 6)).toMatchObject({ bytesRead: 6, eof: true })
  })
})
