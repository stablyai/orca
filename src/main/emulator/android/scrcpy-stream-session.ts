import type { ChildProcess } from 'node:child_process'
import { spawnProcess } from '@orca/process-host'
import { createOutputSink } from '@orca/process-host/bounded-output-sink'
import { connect, type Socket } from 'node:net'
import { randomBytes } from 'node:crypto'
import { RelayFrameBuffer } from '../../../shared/remote-runtime/relay/relay-frame-buffer'
import { errorMessage } from '../../../shared/errors/error-message'
import type { AndroidCommandRunner } from './android-command-runner'
import type { AndroidSdkPaths } from './android-sdk-discovery'
import { ensureAdbOk } from './android-adb-result'
import { processExitDetail } from './process-exit-detail'
import {
  SCRCPY_DEVICE_JAR_PATH,
  pushScrcpyServerArgs,
  scrcpyForwardArgs,
  scrcpyRemoveForwardArgs,
  startScrcpyServerArgs
} from './scrcpy-server-deploy'
import {
  parseScrcpyVideoFrames,
  parseScrcpyVideoMeta,
  type ScrcpyVideoFrame,
  type ScrcpyVideoMeta
} from './scrcpy-video-frame-parser'
import { parseH264SpsPictureSize, type H264PictureSize } from './h264-sps-picture-size'
import { ScrcpyDeviceClipboard, type ScrcpyClipboardDelivery } from './scrcpy-device-clipboard'
import { emulatorProbe, emulatorProbeError } from '../emulator-probe'

// Handshake and server options must match the pinned scrcpy protocol version.

const DEVICE_NAME_BYTES = 64
const DUMMY_BYTE = 1
const DYNAMIC_FORWARD_PORT = 0
const SERVER_LOG_TAIL_BYTES = 16 * 1024

export type ScrcpyStreamCallbacks = {
  onMeta: (meta: ScrcpyVideoMeta) => void
  onFrame: (frame: ScrcpyVideoFrame) => void
  onError: (message: string) => void
  onClose: () => void
  /** Text a person copied on the device; absent when nothing on this host takes it. */
  onClipboard?: ScrcpyClipboardDelivery
}

export type ScrcpyStreamOptions = {
  runner: AndroidCommandRunner
  sdk: AndroidSdkPaths
  serial: string
  localJarPath: string
  localPort?: number
  maxSize?: number
  clipboardAutosync?: boolean
}

export type ScrcpyControlTarget = {
  // Touch positions must carry this size; the server drops events sized for another frame.
  videoSize(): H264PictureSize | null
  sendControl(message: Buffer): boolean
  /** True when the server can add a UHID keyboard without changing the device's keyboard configuration. */
  readonly uhidKeyboard?: boolean
}

// `am get-config` names the keyboard type (`-qwerty-`, or `-nokeys-` without a hardware keyboard).
const UHID_KEYBOARD_PROBE = 'test -r /dev/uhid -a -w /dev/uhid && am get-config'

function newScid(): string {
  // scrcpy expects a signed 32-bit scid formatted as eight hex digits.
  return (randomBytes(4).readUInt32BE(0) & 0x7fffffff).toString(16).padStart(8, '0')
}

export class ScrcpyStreamSession implements ScrcpyControlTarget {
  private server: ChildProcess | null = null
  private videoSocket: Socket | null = null
  private controlSocket: Socket | null = null
  private readonly pendingVideo = new RelayFrameBuffer()
  private readonly deviceClipboard = new ScrcpyDeviceClipboard()
  private metaSeen = false
  private currentVideoSize: H264PictureSize | null = null
  private headerStripped = false
  private closed = false
  private readonly ready: Promise<void>
  private resolveReady: (() => void) | null = null
  private rejectReady: ((error: Error) => void) | null = null
  uhidKeyboard = false

  private constructor(
    private readonly options: ScrcpyStreamOptions,
    private readonly callbacks: ScrcpyStreamCallbacks,
    private readonly scid: string,
    private port: number
  ) {
    this.ready = new Promise((resolve, reject) => {
      this.resolveReady = resolve
      this.rejectReady = reject
    })
  }

  static async start(
    options: ScrcpyStreamOptions,
    callbacks: ScrcpyStreamCallbacks
  ): Promise<ScrcpyStreamSession> {
    const scid = newScid()
    const port = options.localPort ?? DYNAMIC_FORWARD_PORT
    emulatorProbe('scrcpy.start', { serial: options.serial, port, scid })
    const session = new ScrcpyStreamSession(options, callbacks, scid, port)
    try {
      await session.deploy()
      session.spawnServer()
      session.connectSockets()
      await session.ready
    } catch (error) {
      session.close()
      throw error
    }
    return session
  }

  private async deploy(): Promise<void> {
    const { runner, sdk, serial, localJarPath } = this.options
    // Probed once per session, next to the push, so key presses never spawn anything. Only a device
    // that already has a hardware keyboard gets one: attaching the first would change its keyboard
    // configuration and restart activities that don't handle it. Output, not exit status, decides,
    // since adb shell before Android 7 always exits 0.
    const [push, uhid] = await Promise.all([
      runner(sdk.adb, pushScrcpyServerArgs(serial, localJarPath, SCRCPY_DEVICE_JAR_PATH)),
      runner(sdk.adb, ['-s', serial, 'shell', UHID_KEYBOARD_PROBE])
        .then((result) => /-qwerty-/.test(result.stdout))
        .catch(() => false)
    ])
    ensureAdbOk(push, 'scrcpy server push')
    this.uhidKeyboard = uhid
    const forward = ensureAdbOk(
      await runner(sdk.adb, scrcpyForwardArgs(serial, this.port, this.scid)),
      'scrcpy port forward'
    )
    if (this.port === DYNAMIC_FORWARD_PORT) {
      const allocated = Number.parseInt(forward.stdout.trim(), 10)
      if (!Number.isFinite(allocated) || allocated <= 0) {
        throw new Error('adb did not return a local scrcpy port')
      }
      this.port = allocated
      emulatorProbe('scrcpy.forward.port', { serial, port: this.port })
    }
  }

  private spawnServer(): void {
    const { sdk, serial, maxSize, clipboardAutosync } = this.options
    // The command runner's timeout is unsuitable for the long-running server.
    this.server = spawnProcess({
      program: sdk.adb,
      args: startScrcpyServerArgs(serial, { scid: this.scid, maxSize, clipboardAutosync }),
      stdio: ['ignore', 'pipe', 'pipe']
    })
    const serverLog = createOutputSink(SERVER_LOG_TAIL_BYTES, 'tail')
    this.server.stdout?.on('data', serverLog.write)
    this.server.stderr?.on('data', serverLog.write)
    this.server.on('error', (error) => this.fail(error.message))
    this.server.on('exit', (code) => {
      emulatorProbe('scrcpy.server.exit', { code, log: serverLog.text().trim() })
      if (this.metaSeen) {
        this.close()
      }
    })
    // The last output, which names the cause, can arrive after exit.
    this.server.on('close', () => {
      if (this.metaSeen) {
        this.close()
        return
      }
      const detail = processExitDetail(serverLog.text())
      this.fail(`scrcpy server exited before the video stream started${detail && `: ${detail}`}`)
    })
  }

  private connectSockets(): void {
    this.openVideoSocket(0)
  }

  // adb can accept TCP before scrcpy is ready; require its dummy byte before connecting control.
  private openVideoSocket(attempt: number): void {
    if (this.closed) {
      return
    }
    const socket = connect(this.port, '127.0.0.1')
    // error and close can both fire; settle once to avoid duplicate retry chains.
    let settled = false
    const retry = (): void => {
      if (settled || this.closed) {
        return
      }
      settled = true
      socket.destroy()
      if (attempt >= 100) {
        emulatorProbeError('scrcpy.socket.fail', new Error('no data'), { attempt })
        this.fail('scrcpy video stream did not start')
        return
      }
      setTimeout(() => this.openVideoSocket(attempt + 1), 100)
    }
    socket.once('data', (chunk: Buffer) => {
      if (settled) {
        return
      }
      settled = true
      socket.setTimeout(0)
      emulatorProbe('scrcpy.video.connected', { attempt, bytes: chunk.length })
      this.videoSocket = socket
      socket.on('data', (next: Buffer) => this.handleVideoChunk(next))
      socket.on('error', (error) => this.fail(error.message))
      this.handleVideoChunk(chunk)
      this.openControlSocket()
    })
    socket.once('error', retry)
    socket.once('close', retry)
    // Retry accepted connections that never deliver the readiness byte.
    socket.setTimeout(2000, retry)
  }

  private openControlSocket(): void {
    if (this.closed) {
      return
    }
    const socket = connect(this.port, '127.0.0.1')
    // Touch messages are tiny; Nagle would hold them back behind unacknowledged writes.
    socket.setNoDelay(true)
    socket.on('error', (error) =>
      emulatorProbeError('scrcpy.control.fail', error, { serial: this.options.serial })
    )
    socket.on('close', () => {
      if (this.controlSocket === socket) {
        this.controlSocket = null
      }
    })
    // Reading also keeps unused device messages (UHID keyboard LED reports) from backing up.
    socket.on('data', (chunk: Buffer) =>
      this.deviceClipboard.read(chunk, (text) => this.callbacks.onClipboard?.(text) ?? false)
    )
    this.controlSocket = socket
  }

  private handleVideoChunk(chunk: Buffer): void {
    const buffer = this.pendingVideo
    if (chunk.length > 0) {
      // Socket chunks and emitted frames must not share mutable pending storage.
      buffer.append(Buffer.from(chunk))
    }
    // The first socket carries a 1-byte readiness marker + the 64-byte device name.
    if (!this.headerStripped) {
      const headerLen = DUMMY_BYTE + DEVICE_NAME_BYTES
      if (buffer.length < headerLen) {
        return
      }
      buffer.discard(headerLen)
      this.headerStripped = true
    }
    let shouldResolveReady = false
    if (!this.metaSeen) {
      if (buffer.length < 12) {
        return
      }
      const meta = parseScrcpyVideoMeta(buffer.peek(12))!
      this.metaSeen = true
      this.currentVideoSize = { width: meta.width, height: meta.height }
      emulatorProbe('scrcpy.meta', meta)
      this.callbacks.onMeta(meta)
      shouldResolveReady = true
      buffer.discard(12)
    }
    // Route malformed frames through session teardown instead of throwing from the data listener.
    let frames: ScrcpyVideoFrame[]
    try {
      frames = parseScrcpyVideoFrames(buffer)
    } catch (error) {
      this.fail(errorMessage(error))
      return
    }
    if (shouldResolveReady) {
      this.resolveReady?.()
      this.resolveReady = null
      this.rejectReady = null
    }
    for (const frame of frames) {
      if (frame.config) {
        this.updateVideoSize(frame.data)
      }
      this.callbacks.onFrame(frame)
    }
  }

  // The encoder restarts with a new SPS when the device rotates.
  private updateVideoSize(config: Buffer): void {
    const size = parseH264SpsPictureSize(config)
    const current = this.currentVideoSize
    if (!size || (size.width === current?.width && size.height === current.height)) {
      return
    }
    this.currentVideoSize = size
    emulatorProbe('scrcpy.video.size', { serial: this.options.serial, ...size })
  }

  videoSize(): H264PictureSize | null {
    return this.currentVideoSize
  }

  // Returns false once the control socket is gone so callers can fall back to adb.
  sendControl(message: Buffer): boolean {
    const socket = this.controlSocket
    if (this.closed || !socket || socket.destroyed) {
      return false
    }
    this.deviceClipboard.noteControlMessage(message)
    socket.write(message)
    return true
  }

  private fail(message: string): void {
    if (this.closed) {
      return
    }
    emulatorProbeError('scrcpy.fail', new Error(message), { serial: this.options.serial })
    this.rejectReady?.(new Error(message))
    this.resolveReady = null
    this.rejectReady = null
    this.callbacks.onError(message)
    this.close()
  }

  close(): void {
    if (this.closed) {
      return
    }
    this.closed = true
    emulatorProbe('scrcpy.close', { serial: this.options.serial })
    this.videoSocket?.destroy()
    this.controlSocket?.destroy()
    this.server?.kill()
    void this.options
      .runner(this.options.sdk.adb, scrcpyRemoveForwardArgs(this.options.serial, this.port))
      .catch(() => {})
    this.callbacks.onClose()
  }
}
