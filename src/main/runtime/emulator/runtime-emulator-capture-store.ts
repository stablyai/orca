import { randomUUID } from 'node:crypto'
import type { RuntimeFileReadChunkResult } from '../../../shared/file-content/runtime-file-read'

const CAPTURE_TTL_MS = 10 * 60 * 1000
const MAX_HELD_CAPTURES = 8

export type EmulatorCaptureHandle = { captureId: string; byteLength: number }

type HeldCapture = { bytes: Buffer; timer: ReturnType<typeof setTimeout> }

// Captures stay on the host until the client pages them out; replies to paired clients cap at 4 MiB.
export class RuntimeEmulatorCaptureStore {
  private readonly captures = new Map<string, HeldCapture>()

  hold(bytes: Buffer): EmulatorCaptureHandle {
    while (this.captures.size >= MAX_HELD_CAPTURES) {
      const oldest = this.captures.keys().next().value
      if (oldest === undefined) {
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

  readChunk(captureId: string, offset: number, length: number): RuntimeFileReadChunkResult {
    const held = this.captures.get(captureId)
    if (!held) {
      throw new Error('emulator_capture_expired')
    }
    // A stale read must not report eof and release a capture another read is still paging.
    if (offset > held.bytes.length) {
      throw new Error('emulator_capture_offset_out_of_range')
    }
    const end = Math.min(offset + length, held.bytes.length)
    const chunk = held.bytes.subarray(offset, end)
    const eof = end >= held.bytes.length
    if (eof) {
      this.release(captureId)
    }
    return { contentBase64: chunk.toString('base64'), bytesRead: chunk.length, eof }
  }

  release(captureId: string): void {
    const held = this.captures.get(captureId)
    if (held) {
      clearTimeout(held.timer)
      this.captures.delete(captureId)
    }
  }
}
