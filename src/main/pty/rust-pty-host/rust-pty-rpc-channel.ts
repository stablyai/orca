import type { Writable } from 'node:stream'
import {
  encodeFencedWriteCommandFrame,
  encodeJsonCommandFrame,
  encodeWriteCommandFrame,
  MAX_WRITE_CHUNK_BYTES
} from './rust-pty-wire'

const DEFAULT_RPC_TIMEOUT_MS = 10_000

type PendingReply = {
  resolve: (payload: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export class RustPtyRpcChannel {
  private readonly pendingReplies = new Map<number, PendingReply>()
  private nextRequestId = 1

  constructor(
    private readonly stdin: Writable,
    private readonly isClosed: () => boolean
  ) {}

  sendFrame(frame: Buffer): void {
    if (this.isClosed() || this.stdin.destroyed) {
      return
    }
    try {
      this.stdin.write(frame)
    } catch {}
  }

  sendJson(command: Record<string, unknown>): void {
    this.sendFrame(encodeJsonCommandFrame(command))
  }

  sendChunkedWrite(ptyId: number, data: string, expectedFgPgid?: number): void {
    const bytes = Buffer.from(data, 'utf8')
    for (let offset = 0; offset < bytes.length; offset += MAX_WRITE_CHUNK_BYTES) {
      const slice = bytes.subarray(offset, Math.min(bytes.length, offset + MAX_WRITE_CHUNK_BYTES))
      const frame =
        expectedFgPgid !== undefined
          ? encodeFencedWriteCommandFrame(ptyId, expectedFgPgid, slice)
          : encodeWriteCommandFrame(ptyId, slice)
      this.sendFrame(frame)
    }
  }

  call(
    command: Record<string, unknown>,
    timeoutMs = DEFAULT_RPC_TIMEOUT_MS,
    signal?: AbortSignal
  ): Promise<unknown> {
    if (this.isClosed()) {
      return Promise.reject(new Error('orca-terminal-host bridge is closed'))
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
    for (const pending of this.pendingReplies.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pendingReplies.clear()
  }
}
