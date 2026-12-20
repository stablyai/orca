import type { ForegroundWriteGuard } from '../../../shared/terminal/pty/lifecycle/terminal-foreground-observation'
import type { Writable } from 'node:stream'
import {
  encodeFencedWriteCommandFrame,
  encodeJsonCommandFrame,
  encodeWriteCommandFrame,
  MAX_WRITE_CHUNK_BYTES
} from './rust-pty-wire'

const DEFAULT_RPC_TIMEOUT_MS = 10_000
const MAX_CLIENT_QUEUED_WRITE_BYTES = 16 * 1024 * 1024

export type RustPtyBridgeTransport = {
  isClosed: () => boolean
  writePty: (ptyId: number, data: string) => void
  fencedWritePty: (ptyId: number, expectedFgPgid: number, data: string) => void
  sendControl: (command: Record<string, unknown>) => void
  callControl: (command: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>
  unregisterHandle: (ptyId: number) => void
}

export async function writeRustPtyToForeground(
  transport: RustPtyBridgeTransport,
  ptyId: number,
  guard: ForegroundWriteGuard,
  data: string
): Promise<boolean> {
  const result = await transport.callControl({
    op: 'writeToForeground',
    ptyId,
    expectedFgPgid: guard.foregroundPgid,
    expectedLeader: guard.foregroundLeader,
    data
  })
  if (typeof result !== 'boolean') {
    throw new Error('Invalid foreground write response')
  }
  return result
}

type PendingReply = {
  resolve: (payload: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export class RustPtyRpcChannel {
  private readonly pendingReplies = new Map<number, PendingReply>()
  private readonly controlQueue: Buffer[] = []
  private readonly writeQueues = new Map<
    number,
    { frames: Buffer[]; bytes: number; warned: boolean }
  >()
  private readonly activeWritePtys: number[] = []
  private waitingForDrain = false
  private nextRequestId = 1
  private readonly onDrain = (): void => {
    this.waitingForDrain = false
    this.flushQueue()
  }

  constructor(
    private readonly stdin: Writable,
    private readonly isClosed: () => boolean,
    private readonly onWriteError?: (error: Error) => void
  ) {
    this.stdin.on('drain', this.onDrain)
  }

  sendFrame(frame: Buffer): void {
    if (this.isClosed() || this.stdin.destroyed) {
      return
    }
    this.controlQueue.push(frame)
    this.flushQueue()
  }

  sendJson(command: Record<string, unknown>): void {
    this.sendFrame(encodeJsonCommandFrame(command))
  }

  sendChunkedWrite(ptyId: number, data: string, expectedFgPgid?: number): void {
    if (this.isClosed() || this.stdin.destroyed) {
      return
    }
    const bytes = Buffer.from(data, 'utf8')
    let queue = this.writeQueues.get(ptyId)
    if (!queue) {
      queue = { frames: [], bytes: 0, warned: false }
      this.writeQueues.set(ptyId, queue)
      this.activeWritePtys.push(ptyId)
    }
    if (queue.bytes + bytes.length > MAX_CLIENT_QUEUED_WRITE_BYTES) {
      if (!queue.warned) {
        queue.warned = true
        console.warn(
          `[rust-pty-host] PTY ${ptyId} outbound write queue saturated (${queue.bytes} bytes pending); dropping overflow write`
        )
      }
      this.flushQueue()
      return
    }
    for (let offset = 0; offset < bytes.length;) {
      let end = Math.min(bytes.length, offset + MAX_WRITE_CHUNK_BYTES)
      if (end < bytes.length) {
        // Never split a multi-byte UTF-8 sequence across 64 KiB RPC frames so downstream
        // Windows write slicing/preemption cannot insert control bytes inside a character.
        let back = 0
        while (back < 3 && end - back > offset && (bytes[end - back]! & 0xc0) === 0x80) {
          back += 1
        }
        if (back > 0 && end - back > offset && (bytes[end - back]! & 0xc0) !== 0x80) {
          end -= back
        }
      }
      const slice = bytes.subarray(offset, end)
      offset = end
      const frame =
        expectedFgPgid !== undefined
          ? encodeFencedWriteCommandFrame(ptyId, expectedFgPgid, slice)
          : encodeWriteCommandFrame(ptyId, slice)
      queue.frames.push(frame)
      queue.bytes += frame.length
    }
    this.flushQueue()
  }

  dropPtyWrites(ptyId: number): void {
    this.writeQueues.delete(ptyId)
  }

  private nextFrame(): Buffer | undefined {
    const control = this.controlQueue.shift()
    if (control) {
      return control
    }
    while (this.activeWritePtys.length > 0) {
      const ptyId = this.activeWritePtys.shift()!
      const queue = this.writeQueues.get(ptyId)
      if (!queue || queue.frames.length === 0) {
        this.writeQueues.delete(ptyId)
        continue
      }
      const frame = queue.frames.shift()!
      queue.bytes = Math.max(0, queue.bytes - frame.length)
      if (queue.bytes <= MAX_CLIENT_QUEUED_WRITE_BYTES / 2) {
        queue.warned = false
      }
      if (queue.frames.length > 0) {
        this.activeWritePtys.push(ptyId)
      } else {
        this.writeQueues.delete(ptyId)
      }
      return frame
    }
    return undefined
  }

  private flushQueue(): void {
    while (!this.waitingForDrain && !this.isClosed() && !this.stdin.destroyed) {
      const frame = this.nextFrame()
      if (!frame) {
        return
      }
      try {
        if (!this.stdin.write(frame)) {
          this.waitingForDrain = true
          return
        }
      } catch (error) {
        this.onWriteError?.(error instanceof Error ? error : new Error(String(error)))
        return
      }
    }
  }

  call(
    command: Record<string, unknown>,
    timeoutMs = DEFAULT_RPC_TIMEOUT_MS,
    signal?: AbortSignal
  ): Promise<unknown> {
    if (this.isClosed() || this.stdin.destroyed) {
      return Promise.reject(new Error('orca-terminal-host bridge is closed'))
    }
    if (
      command.op === 'writeToForeground' &&
      (this.waitingForDrain || this.writeQueues.has(Number(command.ptyId)))
    ) {
      return Promise.resolve(false)
    }
    if (signal?.aborted) {
      return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'))
    }
    const id = this.nextRequestId++
    return new Promise((resolve, reject) => {
      const cleanup = (): void => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
      }
      const onAbort = (): void => {
        this.pendingReplies.delete(id)
        cleanup()
        reject(signal?.reason instanceof Error ? signal.reason : new Error('aborted'))
      }
      const timer = setTimeout(() => {
        this.pendingReplies.delete(id)
        cleanup()
        reject(new Error(`orca-terminal-host request ${String(command.op)} timed out`))
      }, timeoutMs)
      timer.unref?.()
      signal?.addEventListener('abort', onAbort, { once: true })
      this.pendingReplies.set(id, {
        resolve: (value) => {
          cleanup()
          resolve(value)
        },
        reject: (err) => {
          cleanup()
          reject(err)
        },
        timer
      })
      try {
        this.sendJson({ ...command, id })
      } catch (err) {
        this.pendingReplies.delete(id)
        cleanup()
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  resolveReply(id: number, ok: boolean, payload: unknown, errorMessage: unknown): boolean {
    const pending = this.pendingReplies.get(id)
    if (!pending) {
      return false
    }
    this.pendingReplies.delete(id)
    if (ok) {
      pending.resolve(payload)
    } else {
      pending.reject(
        new Error(
          typeof errorMessage === 'string' ? errorMessage : 'orca-terminal-host command failed'
        )
      )
    }
    return true
  }

  rejectAll(error: Error): void {
    this.stdin.removeListener('drain', this.onDrain)
    this.controlQueue.length = 0
    this.writeQueues.clear()
    this.activeWritePtys.length = 0
    this.waitingForDrain = false
    for (const pending of this.pendingReplies.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pendingReplies.clear()
  }
}
