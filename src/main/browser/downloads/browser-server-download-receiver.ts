import type { FileHandle } from 'node:fs/promises'
import {
  BROWSER_DOWNLOAD_COPY_FRAME_BYTES,
  BROWSER_DOWNLOAD_COPY_FRAME_KIND,
  BROWSER_DOWNLOAD_COPY_WINDOW_BYTES,
  encodeBrowserDownloadCopyAck,
  readBrowserDownloadCopyStreamEvent
} from '#shared/browser/downloads/browser-download-copy-stream'
import type { RemoteRuntimeTransportSubscription } from '#shared/remote-runtime/requests/remote-runtime-subscription-contract'
import type { subscribeRuntimeEnvironment } from '../../runtime/environments/requests/runtime-environment-transport-routing'
import { BROWSER_DOWNLOAD_COPY_MAX_BYTES } from '../guest-lifecycle/manager/downloads/browser-download-copy-offers'

const COPY_PROGRESS_TIMEOUT_MS = 60_000

type StreamCallbacks = Parameters<typeof subscribeRuntimeEnvironment>[5]
type StreamPayload = Parameters<StreamCallbacks['onEvent']>[0]

/** Writes one server download's frames to an open file, acking each once it is on disk. */
export class BrowserServerDownloadReceiver {
  private resolve: () => void = () => {}
  private reject: (error: Error) => void = () => {}
  // A server whose socket stays up but whose file stops arriving frees everything here.
  private readonly stall = setTimeout(
    () => this.fail(new Error('The server stopped sending the file.')),
    COPY_PROGRESS_TIMEOUT_MS
  )
  // Set once the stream opens; acks and close go through it.
  private subscription: RemoteRuntimeTransportSubscription | null = null
  // Frames are written one after another. Once the stream stops none starts, but one already
  // being written still has to settle before the file closes.
  private writes: Promise<void> = Promise.resolve()
  private size: number | null = null
  private received = 0
  private written = 0
  private ended = false
  private settled = false

  constructor(
    private readonly file: FileHandle,
    private readonly signal: AbortSignal,
    private readonly onFailed: () => void
  ) {}

  /** What stopped the stream, or null once every byte is on disk. */
  receive(
    subscribe: (
      callbacks: StreamCallbacks,
      isWanted: () => boolean
    ) => Promise<RemoteRuntimeTransportSubscription>
  ): Promise<unknown> {
    return failureOf(
      new Promise<void>((resolve, reject) => {
        this.resolve = resolve
        this.reject = reject
        if (this.signal.aborted) {
          this.fail(this.abortReason())
          return
        }
        this.signal.addEventListener('abort', () => this.fail(this.abortReason()), { once: true })
        void subscribe(
          {
            onEvent: (payload) => this.onEvent(payload),
            onClose: () => this.fail(new Error('The server stopped sending the file.'))
          },
          () => !this.settled
        ).then(
          (opened) => this.onOpened(opened),
          (error: unknown) => this.fail(toError(error))
        )
      })
    )
  }

  /** The failed write, or null, once no write is under way. */
  writeFailure(): Promise<unknown> {
    return failureOf(this.writes)
  }

  close(): void {
    this.subscription?.close()
    this.subscription = null
  }

  private onOpened(opened: RemoteRuntimeTransportSubscription): void {
    this.subscription = opened
    if (this.settled) {
      opened.close()
    } else if (this.written > 0) {
      // Frames written before the subscription handle arrived.
      opened.sendBinary(encodeBrowserDownloadCopyAck(this.written))
    }
  }

  private onEvent(payload: StreamPayload): void {
    this.stall.refresh()
    if (payload.type === 'binary') {
      this.onFrame(payload.bytes)
      return
    }
    if (payload.type === 'error') {
      this.fail(new Error(payload.message))
      return
    }
    if (payload.type === 'close') {
      this.fail(new Error('The server stopped sending the file.'))
      return
    }
    if (!payload.response.ok) {
      this.fail(new Error(payload.response.error.message))
      return
    }
    const event = readBrowserDownloadCopyStreamEvent(payload.response.result)
    if (event?.type === 'start' && this.size === null) {
      // A server can't fill this disk past the cap it promised.
      if (event.size > BROWSER_DOWNLOAD_COPY_MAX_BYTES) {
        this.fail(new Error('The file is too large to copy.'))
        return
      }
      this.size = event.size
    } else if (event?.type === 'end' && this.size !== null) {
      this.ended = true
      this.finishIfDone()
    } else {
      this.fail(new Error('The server sent an unreadable reply.'))
    }
  }

  private onFrame(frame: Uint8Array): void {
    // Every frame but the last is full, so at most a window of writes ever waits here.
    const bytes = frame.subarray(1)
    const expected =
      this.size === null
        ? 0
        : Math.min(BROWSER_DOWNLOAD_COPY_FRAME_BYTES, this.size - this.received)
    this.received += bytes.byteLength
    if (
      frame[0] !== BROWSER_DOWNLOAD_COPY_FRAME_KIND ||
      expected === 0 ||
      bytes.byteLength !== expected ||
      this.received - this.written > BROWSER_DOWNLOAD_COPY_WINDOW_BYTES
    ) {
      this.fail(new Error('The server sent an unexpected part of the file.'))
      return
    }
    this.writes = this.writes.then(() => this.writeAndAck(bytes))
    this.writes.catch((error: unknown) => this.fail(toError(error)))
  }

  private async writeAndAck(bytes: Uint8Array): Promise<void> {
    for (let offset = 0; offset < bytes.byteLength;) {
      if (this.settled) {
        return
      }
      offset += (await this.file.write(bytes, offset, bytes.byteLength - offset)).bytesWritten
    }
    this.written += bytes.byteLength
    this.stall.refresh()
    this.subscription?.sendBinary(encodeBrowserDownloadCopyAck(this.written))
    this.finishIfDone()
  }

  private finishIfDone(): void {
    if (!this.settled && this.ended && this.size !== null && this.written === this.size) {
      this.settled = true
      clearTimeout(this.stall)
      this.resolve()
    }
  }

  private fail(error: Error): void {
    if (!this.settled) {
      this.settled = true
      this.onFailed()
      clearTimeout(this.stall)
      this.reject(error)
    }
  }

  private abortReason(): Error {
    return this.signal.reason instanceof Error ? this.signal.reason : new Error('Canceled.')
  }
}

/** Null when it succeeds. */
export function failureOf(work: Promise<unknown>): Promise<unknown> {
  return work.then(
    () => null,
    (error: unknown) => error
  )
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}
