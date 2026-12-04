import { AcpConnectionClosedError } from '../transport/acp-errors'
import type { AcpRequestContext } from '../transport/acp-json-rpc-peer'
import type { AcpSharedServerAckFloor } from './acp-shared-server-ack-floor'

const MAX_UNCLAIMED_FRAMES_PER_SESSION = 2_048
export const PARKED_REQUEST_TIMEOUT_MS = 5 * 60_000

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
  | { kind: 'notification'; method: string; params: unknown }
  | { kind: 'prompt-settled'; deliver: () => void }
  | ParkedRequest

export type AcpUnclaimedLeaseSink = {
  deliverNotification: (method: string, params: unknown) => void
  handleRequest: (
    method: string,
    params: unknown,
    context: AcpRequestContext
  ) => unknown | Promise<unknown>
}

/**
 * Per-session FIFO queue for reattached shared-server sessions not yet claimed by their chat.
 * Parked requests terminate on claim, abort signal, server exit, chat drop, or timeout.
 */
export class AcpSharedServerUnclaimedBuffer {
  private readonly slots = new Map<string, { chatId: string; frames: UnclaimedFrame[] }>()

  constructor(
    private readonly ackFloor: AcpSharedServerAckFloor,
    private readonly parkedRequestTimeoutMs = PARKED_REQUEST_TIMEOUT_MS
  ) {}

  get size(): number {
    return this.slots.size
  }

  register(providerSessionId: string, chatId: string): void {
    this.slots.set(providerSessionId, { chatId, frames: [] })
  }

  bufferNotification(
    providerSessionId: string,
    method: string,
    params: unknown,
    seq: number | null
  ): boolean {
    const slot = this.slots.get(providerSessionId)
    if (!slot) {
      return false
    }
    this.ackFloor.noteUnclaimedFrame(providerSessionId, seq)
    if (slot.frames.length >= MAX_UNCLAIMED_FRAMES_PER_SESSION) {
      const evict = slot.frames.findIndex((frame) => frame.kind === 'notification')
      if (evict !== -1) {
        slot.frames.splice(evict, 1)
      }
    }
    slot.frames.push({ kind: 'notification', method, params })
    return true
  }

  enqueuePromptSettled(providerSessionId: string, deliver: () => void): boolean {
    const slot = this.slots.get(providerSessionId)
    if (!slot) {
      return false
    }
    slot.frames.push({ kind: 'prompt-settled', deliver })
    return true
  }

  parkRequest(
    providerSessionId: string,
    method: string,
    params: unknown,
    context: AcpRequestContext,
    seq: number | null
  ): Promise<unknown> | undefined {
    const slot = this.slots.get(providerSessionId)
    if (!slot) {
      return undefined
    }
    this.ackFloor.noteUnclaimedFrame(providerSessionId, seq)
    return new Promise((resolve, reject) => {
      const cancel = (): void => {
        clearTimeout(entry.timer)
        context.signal.removeEventListener('abort', entry.onAbort)
        const idx = slot.frames.indexOf(entry)
        if (idx !== -1) {
          slot.frames.splice(idx, 1)
        }
        settleCanceledRequest(entry, new AcpConnectionClosedError('ACP unclaimed session request cancelled'))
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

  claimAndDrain(providerSessionId: string, lease: AcpUnclaimedLeaseSink): void {
    const slot = this.slots.get(providerSessionId)
    if (!slot) {
      return
    }
    this.slots.delete(providerSessionId)
    this.ackFloor.clearUnclaimedSession(providerSessionId)
    for (const frame of slot.frames) {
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

  drop(providerSessionId: string, error?: Error): void {
    const slot = this.slots.get(providerSessionId)
    if (!slot) {
      return
    }
    this.slots.delete(providerSessionId)
    this.ackFloor.clearUnclaimedSession(providerSessionId)
    for (const frame of slot.frames) {
      if (frame.kind === 'request') {
        clearTimeout(frame.timer)
        frame.context.signal.removeEventListener('abort', frame.onAbort)
        settleCanceledRequest(
          frame,
          error ?? new AcpConnectionClosedError('ACP unclaimed session dropped')
        )
      }
    }
  }

  dropAll(error: Error): void {
    for (const providerSessionId of [...this.slots.keys()]) {
      this.drop(providerSessionId, error)
    }
  }
}

function settleCanceledRequest(entry: ParkedRequest, error: Error): void {
  if (entry.method === 'session/request_permission') {
    entry.resolve({ outcome: { outcome: 'cancelled' } })
  } else {
    entry.reject(error)
  }
}
