import { request as httpRequest, type ClientRequest } from 'node:http'
import type { Socket } from 'node:net'
import { request as httpsRequest } from 'node:https'
import { errorMessage } from '../../shared/errors/error-message'
import { AvccFrameParser, type AvccFrame } from './avcc-frame-parser'

// serve-sim re-sends unchanged screens at ~5 fps, so seconds of socket silence mean a dead stream.
const STALL_MS = 3_000

export type AvccFrameStreamCallbacks = {
  onError: (message: string) => void
  onFrame: (frame: AvccFrame) => void
}

export class AvccFrameStream {
  private readonly parser: AvccFrameParser
  private request: ClientRequest | null = null
  private lastDataAt = 0
  private stopped = false

  constructor(
    private readonly streamUrl: string,
    private readonly callbacks: AvccFrameStreamCallbacks,
    private readonly stallMs = STALL_MS
  ) {
    this.parser = new AvccFrameParser((frame) => {
      if (!this.stopped) {
        this.callbacks.onFrame(frame)
      }
    })
  }

  start(): void {
    const url = new URL(this.streamUrl)
    const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, (response) => {
      if (this.stopped) {
        response.destroy()
        return
      }
      request.setTimeout(0)
      if (response.statusCode !== 200) {
        response.resume()
        this.fail(
          response.statusCode === 503
            ? 'This device has reached its viewer limit. Close another viewer and reconnect.'
            : `Simulator video stream returned HTTP ${response.statusCode}.`
        )
        return
      }
      const stall = response.headers['x-orca-heartbeat'] === '1' ? 45_000 : this.stallMs
      if (stall > 0 && url.pathname.endsWith('/stream.scrcpy')) {
        this.lastDataAt = Date.now()
        this.watchForStall(response.socket, stall)
      }
      response.on('data', (chunk: Buffer) => {
        // serve-sim sends nothing until capture starts; the renderer's first-frame timeout covers that wait.
        if (this.lastDataAt === 0 && stall > 0) {
          this.watchForStall(response.socket, stall)
        }
        this.lastDataAt = Date.now()
        try {
          this.parser.push(chunk)
        } catch (error) {
          this.fail(errorMessage(error))
        }
      })
      response.on('error', (error) =>
        this.fail(
          error.message === 'aborted'
            ? 'The device stream disconnected. Reconnect to continue.'
            : error.message
        )
      )
      response.on('close', () => this.fail('Simulator video stream closed.'))
    })
    this.request = request
    request.on('error', (error) => this.fail(error.message))
    const onConnectTimeout = () =>
      this.fail('The device host did not respond. Check its connection and reconnect.')
    request.setTimeout(20_000, onConnectTimeout)
    request.once('response', () => request.off('timeout', onConnectTimeout))
    request.end()
  }

  stop(): void {
    this.stopped = true
    this.request?.destroy()
    this.request = null
  }

  private watchForStall(socket: Socket, stall: number): void {
    socket.setTimeout(stall)
    socket.on('timeout', () => {
      const idleSince = this.lastDataAt
      const late = Date.now() - idleSince > 1.5 * stall
      // Overdue timers run before queued socket data is read; sleep makes them overdue with none queued.
      setImmediate(() => {
        if (!late && this.lastDataAt === idleSince) {
          this.fail('Simulator video stream stalled.')
          return
        }
        this.lastDataAt = Date.now()
        socket.setTimeout(stall)
      })
    })
  }

  private fail(message: string): void {
    if (this.stopped) {
      return
    }
    this.stop()
    this.callbacks.onError(message)
  }
}
