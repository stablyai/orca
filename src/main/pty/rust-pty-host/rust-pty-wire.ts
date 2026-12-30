import type { PtyCellSize } from '../../../shared/terminal/pty/pty-cell-size'
import { isRecord } from '#shared/validation/record'
export { resolveBundledConptyDllPath } from './rust-pty-conpty-path'

export const MAX_FRAME_PAYLOAD_BYTES = 16 * 1024 * 1024
export const MAX_WRITE_CHUNK_BYTES = 64 * 1024
export const MAX_SESSION_META_BYTES = 16 * 1024

export const KIND_CMD_JSON = 0x01
export const KIND_CMD_WRITE = 0x02
export const KIND_CMD_FENCED_WRITE = 0x03

export const KIND_EVT_JSON = 0x81
export const KIND_EVT_DATA = 0x82

export type RustPtyInspectResult = {
  ptyId: number
  pid?: number
  alive: boolean
  fgPgid?: number | null
  foregroundProcess?: string | null
  hasChildren?: boolean | null
  tty?: string | null
  jobPids?: number[] | null
}

export function invokeListenerSafely<T>(listeners: Iterable<(arg: T) => void>, arg: T): void {
  for (const listener of Array.from(listeners)) {
    try {
      listener(arg)
    } catch (error) {
      console.error('[rust-pty-host] PTY listener threw:', error)
    }
  }
}

export function parsePositiveIntArray(value: unknown): number[] | null {
  return Array.isArray(value)
    ? value.filter(
        (item): item is number => typeof item === 'number' && Number.isInteger(item) && item > 0
      )
    : null
}

export function parseInspectResult(ptyId: number, raw: unknown): RustPtyInspectResult | null {
  if (!isRecord(raw)) {
    return null
  }
  return {
    ptyId,
    alive: raw.alive === true,
    ...(typeof raw.pid === 'number' ? { pid: raw.pid } : {}),
    fgPgid: typeof raw.fgPgid === 'number' ? raw.fgPgid : null,
    foregroundProcess: typeof raw.foregroundProcess === 'string' ? raw.foregroundProcess : null,
    hasChildren: typeof raw.hasChildren === 'boolean' ? raw.hasChildren : null,
    tty: typeof raw.tty === 'string' ? raw.tty : null,
    jobPids: parsePositiveIntArray(raw.jobPids)
  }
}

export type DecodedHostFrame =
  | { kind: 'json'; value: unknown }
  | { kind: 'data'; ptyId: number; fgPgid: number; data: Buffer }

function checkFramePayloadLimit(payloadLen: number): void {
  if (payloadLen > MAX_FRAME_PAYLOAD_BYTES) {
    throw new RangeError(
      `Rust PTY host command payload ${payloadLen} exceeds maximum ${MAX_FRAME_PAYLOAD_BYTES}`
    )
  }
}

export function encodeJsonCommandFrame(command: Record<string, unknown>): Buffer {
  const json = JSON.stringify(command)
  const payloadLen = Buffer.byteLength(json, 'utf8')
  checkFramePayloadLimit(payloadLen)
  const frame = Buffer.allocUnsafe(5 + payloadLen)
  frame.writeUInt32BE(payloadLen, 0)
  frame[4] = KIND_CMD_JSON
  frame.write(json, 5, payloadLen, 'utf8')
  return frame
}

export function encodeWriteCommandFrame(ptyId: number, data: string | Buffer): Buffer {
  const dataLen = typeof data === 'string' ? Buffer.byteLength(data, 'utf8') : data.length
  const payloadLen = 4 + dataLen
  checkFramePayloadLimit(payloadLen)
  const frame = Buffer.allocUnsafe(5 + payloadLen)
  frame.writeUInt32BE(payloadLen, 0)
  frame[4] = KIND_CMD_WRITE
  frame.writeUInt32BE(ptyId >>> 0, 5)
  if (dataLen > 0) {
    if (typeof data === 'string') {
      frame.write(data, 9, dataLen, 'utf8')
    } else {
      data.copy(frame, 9)
    }
  }
  return frame
}

export type BufferedPtyEvent =
  | { type: 'data'; fgPgid: number; data: Buffer }
  | { type: 'inputClosed'; reason: string }
  | { type: 'exit'; exitCode: number; signal?: number }

export type RustPtySpawnOptions = {
  cols?: number
  rows?: number
  cell?: PtyCellSize
  cwd?: string
  env?: Record<string, string | undefined>
  name?: string
  conptyDllPath?: string
  preferSystemConpty?: boolean
  meta?: string
  signal?: AbortSignal
  spawnTimeoutMs?: number
}

export function encodeEnvPairs(env: RustPtySpawnOptions['env']) {
  if (!env) {
    return undefined
  }
  return Object.entries(env).filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string'
  )
}

export function buildRustPtySpawnEnv(
  options: Pick<RustPtySpawnOptions, 'cwd' | 'env' | 'name'>
): [string, string][] | undefined {
  const needsPwd = process.platform !== 'win32' && Boolean(options.cwd)
  const explicitName = options.name?.trim()
  const baseEnv = options.env
  const existingTerm = baseEnv?.TERM?.trim()
  const needsTerm = Boolean(explicitName) || (baseEnv !== undefined && !existingTerm)
  if (!baseEnv && !needsPwd && !needsTerm) {
    return undefined
  }
  const merged: Record<string, string | undefined> = { ...(baseEnv ?? process.env) }
  if (needsPwd && options.cwd) {
    merged.PWD = options.cwd
  }
  if (explicitName) {
    merged.TERM = explicitName
  } else if (!merged.TERM?.trim()) {
    merged.TERM = 'xterm-256color'
  }
  return encodeEnvPairs(merged)
}

export function buildRustPtySpawnPayload(params: {
  ptyId: number
  file: string
  args: string[]
  cols: number
  rows: number
  options: RustPtySpawnOptions
  conptyDllPath?: string
  activeProcessLimit: number | null
}): Record<string, unknown> {
  const { ptyId, file, args, cols, rows, options, conptyDllPath, activeProcessLimit } = params
  if (
    options.meta !== undefined &&
    Buffer.byteLength(options.meta, 'utf8') > MAX_SESSION_META_BYTES
  ) {
    throw new RangeError(`Rust PTY session meta exceeds maximum ${MAX_SESSION_META_BYTES} bytes`)
  }
  const envPairs = buildRustPtySpawnEnv(options)
  return {
    op: 'spawn',
    ptyId,
    file,
    args,
    ...(options.cwd ? { cwd: options.cwd } : {}),
    ...(envPairs ? { env: envPairs } : {}),
    ...(options.name ? { name: options.name } : {}),
    ...(activeProcessLimit ? { activeProcessLimit } : {}),
    ...(conptyDllPath ? { conptyDllPath } : {}),
    ...(options.preferSystemConpty ? { preferSystemConpty: true } : {}),
    ...(options.meta !== undefined ? { meta: options.meta } : {}),
    cols,
    rows
  }
}

export function parseHostEventMessage(
  message: Record<string, unknown>
): { ptyId: number; event: BufferedPtyEvent } | null {
  if (typeof message.event !== 'string' || typeof message.ptyId !== 'number') {
    return null
  }
  if (message.event === 'exit') {
    const exitCode = typeof message.exitCode === 'number' ? message.exitCode : 1
    const signal = typeof message.signal === 'number' ? message.signal : undefined
    return {
      ptyId: message.ptyId,
      event: { type: 'exit', exitCode, ...(signal !== undefined ? { signal } : {}) }
    }
  }
  if (message.event === 'inputClosed') {
    const reason = typeof message.reason === 'string' ? message.reason : 'input_closed'
    return { ptyId: message.ptyId, event: { type: 'inputClosed', reason } }
  }
  return null
}

export function encodeFencedWriteCommandFrame(
  ptyId: number,
  expectedFgPgid: number,
  data: string | Buffer
): Buffer {
  const dataLen = typeof data === 'string' ? Buffer.byteLength(data, 'utf8') : data.length
  const payloadLen = 8 + dataLen
  checkFramePayloadLimit(payloadLen)
  const frame = Buffer.allocUnsafe(5 + payloadLen)
  frame.writeUInt32BE(payloadLen, 0)
  frame[4] = KIND_CMD_FENCED_WRITE
  frame.writeUInt32BE(ptyId >>> 0, 5)
  frame.writeInt32BE(expectedFgPgid | 0, 9)
  if (dataLen > 0) {
    if (typeof data === 'string') {
      frame.write(data, 13, dataLen, 'utf8')
    } else {
      data.copy(frame, 13)
    }
  }
  return frame
}

export class RustPtyFrameDecoder {
  private chunks: Buffer[] = []
  private bufferedBytes = 0

  push(chunk: Buffer): DecodedHostFrame[] {
    if (chunk.length === 0) {
      return []
    }
    // Common case: no prior partial frame; decode directly from `chunk` with a single cursor.
    if (this.bufferedBytes === 0) {
      return this.decodeBuffer(chunk)
    }

    this.chunks.push(chunk)
    this.bufferedBytes += chunk.length
    if (this.bufferedBytes < 5) {
      return []
    }
    const firstPayloadLen = this.peekPayloadLength()
    if (firstPayloadLen > MAX_FRAME_PAYLOAD_BYTES) {
      this.chunks = []
      this.bufferedBytes = 0
      throw new Error(`Rust PTY host frame payload ${firstPayloadLen} exceeds limit`)
    }
    if (this.bufferedBytes < 5 + firstPayloadLen) {
      return []
    }

    const merged = Buffer.concat(this.chunks, this.bufferedBytes)
    this.chunks = []
    this.bufferedBytes = 0
    return this.decodeBuffer(merged)
  }

  private decodeBuffer(buf: Buffer): DecodedHostFrame[] {
    const frames: DecodedHostFrame[] = []
    const bufLen = buf.length
    let offset = 0
    while (bufLen - offset >= 5) {
      const payloadLen = buf.readUInt32BE(offset)
      if (payloadLen > MAX_FRAME_PAYLOAD_BYTES) {
        throw new Error(`Rust PTY host frame payload ${payloadLen} exceeds limit`)
      }
      const totalLen = 5 + payloadLen
      if (bufLen - offset < totalLen) {
        break
      }
      const kind = buf[offset + 4]!
      const payloadStart = offset + 5
      const frameEnd = offset + totalLen
      offset = frameEnd

      if (kind === KIND_EVT_JSON) {
        let value: unknown
        try {
          value = JSON.parse(buf.toString('utf8', payloadStart, frameEnd))
        } catch (error) {
          // Persist trailing bytes on parse error so the remainder stays intact for later pushes.
          if (offset < bufLen) {
            const tail = buf.subarray(offset)
            this.chunks = [tail]
            this.bufferedBytes = tail.length
          }
          throw error
        }
        frames.push({ kind: 'json', value })
      } else if (kind === KIND_EVT_DATA && payloadLen >= 8) {
        // Copy out so the frame does not retain a larger transport buffer.
        const dataLen = payloadLen - 8
        const data = Buffer.allocUnsafe(dataLen)
        if (dataLen > 0) {
          buf.copy(data, 0, payloadStart + 8, frameEnd)
        }
        frames.push({
          kind: 'data',
          ptyId: buf.readUInt32BE(payloadStart),
          fgPgid: buf.readInt32BE(payloadStart + 4),
          data
        })
      }
    }
    if (offset < bufLen) {
      const tail = buf.subarray(offset)
      this.chunks = [tail]
      this.bufferedBytes = tail.length
    }
    return frames
  }

  private peekPayloadLength(): number {
    const first = this.chunks[0]!
    if (first.length >= 4) {
      return first.readUInt32BE(0)
    }
    let len = 0
    let remaining = 4
    const chunkCount = this.chunks.length
    for (let c = 0; c < chunkCount && remaining > 0; c++) {
      const part = this.chunks[c]!
      const partLen = part.length
      for (let i = 0; i < partLen && remaining > 0; i++, remaining--) {
        len = len * 256 + part[i]!
      }
    }
    return len >>> 0
  }
}
