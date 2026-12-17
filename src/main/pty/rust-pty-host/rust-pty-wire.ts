import type { PtyCellSize } from '../../../shared/terminal/pty/pty-cell-size'
import { access } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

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

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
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

function encodeFrame(kind: number, payload: Buffer): Buffer {
  if (payload.length > MAX_FRAME_PAYLOAD_BYTES) {
    throw new RangeError(
      `Rust PTY host command payload ${payload.length} exceeds maximum ${MAX_FRAME_PAYLOAD_BYTES}`
    )
  }
  const header = Buffer.allocUnsafe(5)
  header.writeUInt32BE(payload.length, 0)
  header.writeUInt8(kind, 4)
  return Buffer.concat([header, payload])
}

export function encodeJsonCommandFrame(command: Record<string, unknown>): Buffer {
  return encodeFrame(KIND_CMD_JSON, Buffer.from(JSON.stringify(command), 'utf8'))
}

export function encodeWriteCommandFrame(ptyId: number, data: string | Buffer): Buffer {
  const bytes = typeof data === 'string' ? Buffer.from(data, 'utf8') : data
  const payload = Buffer.allocUnsafe(4 + bytes.length)
  payload.writeUInt32BE(ptyId >>> 0, 0)
  bytes.copy(payload, 4)
  return encodeFrame(KIND_CMD_WRITE, payload)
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

const conptyDllCache = new Map<string, Promise<string | undefined>>()
const requireFromWire = createRequire(__filename)

export function resolveBundledConptyDllPath(binaryPath: string): Promise<string | undefined> {
  if (process.platform !== 'win32') {
    return Promise.resolve(undefined)
  }
  const cached = conptyDllCache.get(binaryPath)
  if (cached !== undefined) {
    return cached
  }
  const pending = (async (): Promise<string | undefined> => {
    const binDir = dirname(binaryPath)
    const resourcesPath =
      'resourcesPath' in process && typeof process.resourcesPath === 'string'
        ? process.resourcesPath
        : undefined
    const candidates = [
      join(binDir, 'conpty', 'conpty.dll'),
      join(binDir, 'conpty.dll'),
      ...(resourcesPath
        ? [
            join(resourcesPath, 'node_modules/node-pty/build/Release/conpty/conpty.dll'),
            join(
              resourcesPath,
              'app.asar.unpacked/node_modules/node-pty/build/Release/conpty/conpty.dll'
            )
          ]
        : [])
    ]
    try {
      const pkgPath = requireFromWire.resolve('node-pty/package.json')
      candidates.push(join(dirname(pkgPath), 'build/Release/conpty/conpty.dll'))
    } catch {}
    for (const candidate of candidates) {
      try {
        await Promise.all([access(candidate), access(join(dirname(candidate), 'OpenConsole.exe'))])
        return candidate
      } catch {}
    }
    return undefined
  })()
  conptyDllCache.set(binaryPath, pending)
  return pending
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
  const bytes = typeof data === 'string' ? Buffer.from(data, 'utf8') : data
  const payload = Buffer.allocUnsafe(8 + bytes.length)
  payload.writeUInt32BE(ptyId >>> 0, 0)
  payload.writeInt32BE(expectedFgPgid | 0, 4)
  bytes.copy(payload, 8)
  return encodeFrame(KIND_CMD_FENCED_WRITE, payload)
}

export class RustPtyFrameDecoder {
  private chunks: Buffer[] = []
  private bufferedBytes = 0

  push(chunk: Buffer): DecodedHostFrame[] {
    if (chunk.length === 0) {
      return []
    }
    this.chunks.push(chunk)
    this.bufferedBytes += chunk.length

    const frames: DecodedHostFrame[] = []
    while (this.bufferedBytes >= 5) {
      const payloadLen = this.peekPayloadLength()
      if (payloadLen > MAX_FRAME_PAYLOAD_BYTES) {
        this.chunks = []
        this.bufferedBytes = 0
        throw new Error(`Rust PTY host frame payload ${payloadLen} exceeds limit`)
      }
      const totalLen = 5 + payloadLen
      if (this.bufferedBytes < totalLen) {
        break
      }
      const buf = this.consolidate()
      const kind = buf.readUInt8(4)
      const payload = buf.subarray(5, totalLen)
      const remaining = buf.subarray(totalLen)
      this.chunks = remaining.length > 0 ? [remaining] : []
      this.bufferedBytes = remaining.length

      if (kind === KIND_EVT_JSON) {
        const value: unknown = JSON.parse(payload.toString('utf8'))
        frames.push({ kind: 'json', value })
      } else if (kind === KIND_EVT_DATA && payload.length >= 8) {
        // Copy out so the slice does not retain a larger consolidated transport buffer.
        frames.push({
          kind: 'data',
          ptyId: payload.readUInt32BE(0),
          fgPgid: payload.readInt32BE(4),
          data: Buffer.from(payload.subarray(8))
        })
      }
    }
    return frames
  }

  private peekPayloadLength(): number {
    if (this.chunks[0].length >= 4) {
      return this.chunks[0].readUInt32BE(0)
    }
    let len = 0
    let remaining = 4
    for (let c = 0; c < this.chunks.length && remaining > 0; c++) {
      for (let i = 0; i < this.chunks[c].length && remaining > 0; i++, remaining--) {
        len = len * 256 + this.chunks[c][i]
      }
    }
    return len >>> 0
  }
  private consolidate(): Buffer {
    if (this.chunks.length === 1) {
      return this.chunks[0]
    }
    const merged = Buffer.concat(this.chunks, this.bufferedBytes)
    this.chunks = [merged]
    return merged
  }
}
