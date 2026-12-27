import { randomUUID } from 'node:crypto'
import type {
  EmulatorCaptureChunk,
  EmulatorCaptureHandle
} from '../../../shared/emulator/emulator-capture'

const CAPTURE_TTL_MS = 10 * 60 * 1000
const MAX_HELD_CAPTURES = 8

type HeldCapture = { bytes: Buffer; timer: ReturnType<typeof setTimeout> }

/** Holds a capture on the device's host until the client that asked has paged it out. */
export class EmulatorCaptureStore {
  private readonly captures = new Map<string, HeldCapture>()

  hold(bytes: Buffer): EmulatorCaptureHandle {
    for (const oldest of this.captures.keys()) {
      if (this.captures.size < MAX_HELD_CAPTURES) {
        break
      }
      this.release(oldest)
    }
    const captureId = randomUUID()
    const timer = setTimeout(() => this.release(captureId), CAPTURE_TTL_MS)
    timer.unref?.()
    this.captures.set(captureId, { bytes, timer })
    return { captureId, byteLength: bytes.length }
  }

  readChunk(captureId: string, offset: number, length: number): EmulatorCaptureChunk {
    const held = this.captures.get(captureId)
    if (!held) {
      throw new Error('This screenshot is no longer available. Take it again.')
    }
    // An offset past the end must not read as EOF and release a capture still being paged.
    if (offset > held.bytes.length) {
      throw new Error('Screenshot read past the end of the capture.')
    }
    const chunk = held.bytes.subarray(offset, offset + length)
    const eof = offset + chunk.length === held.bytes.length
    if (eof) {
      this.release(captureId)
    }
    return { contentBase64: chunk.toString('base64'), bytesRead: chunk.length, eof }
  }

  private release(captureId: string): void {
    clearTimeout(this.captures.get(captureId)?.timer)
    this.captures.delete(captureId)
  }
}
