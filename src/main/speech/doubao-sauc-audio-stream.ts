import WebSocket from 'ws'
import {
  CLOUD_TRANSCRIPTION_SAMPLE_RATE,
  MAX_CLOUD_TRANSCRIPTION_SECONDS
} from '../../shared/speech/dictation/dictation-finish-deadlines'
import { resampleToRate } from './stt-audio-resample'
import { encodeDoubaoAudioRequest } from './doubao-sauc-protocol'
import { DoubaoPcmChunker } from './doubao-pcm-chunker'

const MAX_PENDING_BYTES = 2 * 1024 * 1024
const MAX_CLOUD_SAMPLES = MAX_CLOUD_TRANSCRIPTION_SECONDS * CLOUD_TRANSCRIPTION_SAMPLE_RATE

export class DoubaoSaucAudioStream {
  private readonly chunker: DoubaoPcmChunker
  audioSamples = 0
  private audioSequence = 0
  private pendingAudio: Buffer[] = []
  private pendingBytes = 0
  private compressionQueue: Promise<void> = Promise.resolve()
  private compressionQueueBytes = 0
  private opened = false
  private failed = false
  private accepting = true

  constructor(
    private readonly socket: WebSocket,
    private readonly onFailure: (error: string) => void
  ) {
    this.chunker = new DoubaoPcmChunker((chunk) => {
      this.queueAudio(chunk)
      return !this.failed
    })
  }

  feedAudio(samples: Float32Array, sampleRate: number): boolean {
    if (!this.accepting || this.failed) {
      return false
    }
    const room = MAX_CLOUD_SAMPLES - this.audioSamples
    if (room <= 0) {
      return false
    }
    const normalized = resampleToRate(samples, sampleRate, CLOUD_TRANSCRIPTION_SAMPLE_RATE)
    const kept = normalized.subarray(0, room)
    this.audioSamples += kept.length
    this.chunker.push(kept)
    return this.audioSamples === MAX_CLOUD_SAMPLES
  }

  open(): void {
    this.opened = true
    this.flushPendingAudio()
  }

  finish(): void {
    this.accepting = false
    const remainder = this.chunker.flush()
    if (remainder) {
      this.queueAudio(remainder)
    }
    this.flushPendingAudio()
    if (!this.failed) {
      this.sendAudio(Buffer.alloc(0), true)
    }
  }

  cancel(): void {
    this.failed = true
    this.accepting = false
    this.pendingAudio = []
    this.pendingBytes = 0
  }

  private queueAudio(pcm: Buffer): void {
    if (this.failed) {
      return
    }
    if (!this.opened) {
      this.pendingBytes += pcm.byteLength
      if (this.pendingBytes > MAX_PENDING_BYTES) {
        this.fail('Doubao audio upload fell behind. Check your connection and try again.')
        return
      }
      this.pendingAudio.push(Buffer.from(pcm))
      return
    }
    this.sendAudio(pcm)
  }

  private flushPendingAudio(): void {
    for (const pcm of this.pendingAudio.splice(0)) {
      this.pendingBytes -= pcm.byteLength
      this.sendAudio(pcm)
      if (this.failed) {
        return
      }
    }
  }

  private sendAudio(pcm: Buffer, last = false): void {
    if (this.socket.readyState !== WebSocket.OPEN || this.failed) {
      return
    }
    if (this.compressionQueueBytes + pcm.byteLength > MAX_PENDING_BYTES) {
      this.fail('Doubao audio upload fell behind. Check your connection and try again.')
      return
    }
    this.compressionQueueBytes += pcm.byteLength
    const sequence = ++this.audioSequence
    this.compressionQueue = this.compressionQueue.then(async () => {
      try {
        if (this.failed || this.socket.readyState !== WebSocket.OPEN) {
          return
        }
        const frame = await encodeDoubaoAudioRequest(pcm, sequence, last)
        if (this.socket.bufferedAmount + frame.byteLength > MAX_PENDING_BYTES) {
          this.fail('Doubao audio upload fell behind. Check your connection and try again.')
          return
        }
        this.socket.send(frame, (error) => {
          if (error) {
            this.fail(`Doubao audio upload failed: ${error.message}`)
          }
        })
      } catch (error) {
        this.fail(
          `Doubao audio upload failed: ${error instanceof Error ? error.message : String(error)}`
        )
      } finally {
        this.compressionQueueBytes -= pcm.byteLength
      }
    })
  }

  private fail(error: string): void {
    this.failed = true
    this.pendingAudio = []
    this.pendingBytes = 0
    this.onFailure(error)
  }
}
