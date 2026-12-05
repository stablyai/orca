import { AcpConnectionClosedError } from '../transport/acp-errors'
import type { AcpRequestContext } from '../transport/acp-json-rpc-peer'
import type { AcpSharedServerAckFloor } from './acp-shared-server-ack-floor'

export const MAX_UNCLAIMED_BYTES_PER_SESSION = 4 * 1024 * 1024
export const MAX_UNCLAIMED_TOTAL_BYTES = 16 * 1024 * 1024
export const PARKED_REQUEST_TIMEOUT_MS = 5 * 60_000
const MIN_FRAME_BYTES = 64

type ParkedRequest = {
  kind: 'request'
  method: string
  params: unknown
  context: AcpRequestContext
  timer: ReturnType<typeof setTimeout>
  onAbort: () => void
  resolve: (value: unknown) => void
  reject: (error: unknown) => void
}
type UnclaimedFrame =
  | { kind: 'notification'; method: string; params: unknown; bytes: number; seq: number | null }
  | { kind: 'prompt-settled'; deliver: () => void }
  | ParkedRequest
type UnclaimedSlot = {
  frames: (UnclaimedFrame | null)[]
  head: number
  notifCursor: number
  bytes: number
  truncatedThroughSeq: number
}

export type AcpUnclaimedLeaseSink = {
  deliverNotification: (method: string, params: unknown) => void
  handleRequest: (method: string, params: unknown, context: AcpRequestContext) => unknown
}

function serializedBytes(value: unknown, overflowCap: number): number {
  try {
    return Math.max(MIN_FRAME_BYTES, Buffer.byteLength(JSON.stringify(value ?? null), 'utf8'))
  } catch {
    return overflowCap + 1
  }
}

function settleCanceled(entry: ParkedRequest, error: Error): void {
  clearTimeout(entry.timer)
  entry.context.signal.removeEventListener('abort', entry.onAbort)
  if (entry.method === 'session/request_permission') {
    entry.resolve({ outcome: { outcome: 'cancelled' } })
  } else {
    entry.reject(error)
  }
}

/** Per-session byte-bounded FIFO queue for unclaimed reattached sessions. */
export class AcpSharedServerUnclaimedBuffer {
  private readonly slots = new Map<string, UnclaimedSlot>()
  private totalBytes = 0

  constructor(
    private readonly ackFloor: AcpSharedServerAckFloor,
    private readonly parkedRequestTimeoutMs = PARKED_REQUEST_TIMEOUT_MS,
    private readonly maxSessionBytes = MAX_UNCLAIMED_BYTES_PER_SESSION,
    private readonly maxTotalBytes = MAX_UNCLAIMED_TOTAL_BYTES
  ) {}

  get size(): number {
    return this.slots.size
  }
  get bufferedBytes(): number {
    return this.totalBytes
  }
  truncatedThrough = (id: string): number => this.slots.get(id)?.truncatedThroughSeq ?? 0
  register(id: string, _chatId?: string): void {
    this.totalBytes -= this.slots.get(id)?.bytes ?? 0
    this.slots.set(id, { frames: [], head: 0, notifCursor: 0, bytes: 0, truncatedThroughSeq: 0 })
  }

  bufferNotification(id: string, method: string, params: unknown, seq: number | null): boolean {
    const slot = this.slots.get(id)
    if (!slot) {
      return false
    }
    this.ackFloor.noteUnclaimedFrame(id, seq)
    const bytes = serializedBytes(params, Math.max(this.maxSessionBytes, this.maxTotalBytes))
    if (bytes > this.maxSessionBytes || bytes > this.maxTotalBytes) {
      slot.truncatedThroughSeq = Math.max(slot.truncatedThroughSeq, seq ?? 1)
      return true
    }
    while (slot.bytes + bytes > this.maxSessionBytes && this.evictOldestNotification(slot)) {
      /* evict within slot */
    }
    while (this.totalBytes + bytes > this.maxTotalBytes) {
      const victim = this.largestNotificationSlot()
      if (!victim || !this.evictOldestNotification(victim)) {
        break
      }
    }
    slot.frames.push({ kind: 'notification', method, params, bytes, seq })
    slot.bytes += bytes
    this.totalBytes += bytes
    return true
  }

  enqueuePromptSettled(id: string, deliver: () => void): boolean {
    const slot = this.slots.get(id)
    if (!slot) {
      return false
    }
    slot.frames.push({ kind: 'prompt-settled', deliver })
    return true
  }

  parkRequest(
    id: string,
    method: string,
    params: unknown,
    context: AcpRequestContext,
    seq: number | null
  ): Promise<unknown> | undefined {
    const slot = this.slots.get(id)
    if (!slot) {
      return undefined
    }
    this.ackFloor.noteUnclaimedFrame(id, seq)
    return new Promise((resolve, reject) => {
      const cancel = (): void => {
        const idx = slot.frames.indexOf(entry, slot.head)
        if (idx !== -1) {
          slot.frames[idx] = null
        }
        settleCanceled(entry, new AcpConnectionClosedError('ACP unclaimed request cancelled'))
      }
      const entry: ParkedRequest = {
        kind: 'request',
        method,
        params,
        context,
        timer: setTimeout(cancel, this.parkedRequestTimeoutMs),
        onAbort: cancel,
        resolve,
        reject
      }
      entry.timer.unref?.()
      if (context.signal.aborted) {
        cancel()
        return
      }
      context.signal.addEventListener('abort', entry.onAbort, { once: true })
      slot.frames.push(entry)
    })
  }

  claimAndDrain(id: string, lease: AcpUnclaimedLeaseSink): void {
    const slot = this.takeSlot(id)
    if (!slot) {
      return
    }
    for (let i = slot.head; i < slot.frames.length; i += 1) {
      const frame = slot.frames[i]
      if (!frame) {
        continue
      }
      if (frame.kind === 'notification') {
        lease.deliverNotification(frame.method, frame.params)
      } else if (frame.kind === 'prompt-settled') {
        frame.deliver()
      } else {
        clearTimeout(frame.timer)
        frame.context.signal.removeEventListener('abort', frame.onAbort)
        try {
          Promise.resolve(lease.handleRequest(frame.method, frame.params, frame.context)).then(
            frame.resolve,
            frame.reject
          )
        } catch (error) {
          frame.reject(error)
        }
      }
    }
  }

  drop(id: string, error?: Error): void {
    const slot = this.takeSlot(id)
    if (!slot) {
      return
    }
    const err = error ?? new AcpConnectionClosedError('ACP unclaimed session dropped')
    for (let i = slot.head; i < slot.frames.length; i += 1) {
      const frame = slot.frames[i]
      if (frame?.kind === 'request') {
        settleCanceled(frame, err)
      }
    }
  }

  dropAll(error: Error): void {
    for (const id of this.slots.keys()) {
      this.drop(id, error)
    }
  }

  private takeSlot(providerSessionId: string): UnclaimedSlot | undefined {
    const slot = this.slots.get(providerSessionId)
    if (!slot) {
      return undefined
    }
    this.slots.delete(providerSessionId)
    this.totalBytes = Math.max(0, this.totalBytes - slot.bytes)
    this.ackFloor.clearUnclaimedSession(providerSessionId)
    return slot
  }

  private evictOldestNotification(slot: UnclaimedSlot): boolean {
    while (slot.notifCursor < slot.frames.length) {
      const frame = slot.frames[slot.notifCursor]
      slot.notifCursor += 1
      if (frame?.kind === 'notification') {
        slot.frames[slot.notifCursor - 1] = null
        slot.bytes = Math.max(0, slot.bytes - frame.bytes)
        this.totalBytes = Math.max(0, this.totalBytes - frame.bytes)
        slot.truncatedThroughSeq = Math.max(slot.truncatedThroughSeq, frame.seq ?? 1)
        while (slot.head < slot.frames.length && slot.frames[slot.head] === null) {
          slot.head += 1
        }
        if (slot.head >= 64 && slot.head * 2 >= slot.frames.length) {
          slot.frames = slot.frames.slice(slot.head)
          slot.notifCursor = Math.max(0, slot.notifCursor - slot.head)
          slot.head = 0
        }
        return true
      }
    }
    return false
  }

  private largestNotificationSlot(): UnclaimedSlot | null {
    let best: UnclaimedSlot | null = null
    for (const slot of this.slots.values()) {
      if (slot.bytes > 0 && (!best || slot.bytes > best.bytes)) {
        best = slot
      }
    }
    return best
  }
}
