// Ordered per-lease RPC dispatch and in-flight session/new orphan cleanup for AcpSharedServerLease.
import type { z } from 'zod'
import type { AcpSessionCallOptions } from '../protocol/acp-session-call'
import { AcpConnectionClosedError } from '../transport/acp-errors'
import type { AcpSharedServerLease } from './acp-shared-server-lease'
import {
  awaitBounded,
  closeSharedServerLeaseSession,
  extractSessionIdFromResult
} from './acp-shared-server-lease-session-open'
import type { AcpLeaseEventDispatcher, AcpLeasePendingCalls } from './acp-shared-server-lease-state'
import type { AcpSharedServerHost } from './acp-shared-server-types'

export type InFlightSessionCreate = {
  done: Promise<void>
  settle: () => void
}

export function createInFlightSessionCreate(input: {
  host: AcpSharedServerHost
  closeTimeoutMs: number
  isClosing: () => boolean
  setCloseSessionId: (id: string) => void
  clearCloseSessionIdIf: (id: string) => void
  setCurrent: (entry: InFlightSessionCreate | null) => void
  isCurrent: (entry: InFlightSessionCreate) => boolean
}): {
  onLateReply: (result: unknown, hasResult: boolean) => void
  clear: () => void
} {
  let settle = (): void => {}
  const done = new Promise<void>((resolve) => {
    settle = resolve
  })
  const entry: InFlightSessionCreate = { done, settle }
  input.setCurrent(entry)
  const finish = (): void => {
    if (input.isCurrent(entry)) {
      input.setCurrent(null)
      settle()
    }
  }
  return {
    clear: finish,
    onLateReply: (result, hasResult) => {
      const sid = hasResult ? extractSessionIdFromResult(result) : null
      if (sid) {
        input.setCloseSessionId(sid)
        if (!input.isClosing() && !input.host.closed) {
          void closeSharedServerLeaseSession(input.host, sid, input.closeTimeoutMs).then(
            (closed) => {
              if (closed) {
                input.clearCloseSessionIdIf(sid)
              }
            }
          )
        }
      }
      finish()
    }
  }
}

export function invokeOrderedLeaseCall<T>(input: {
  host: AcpSharedServerHost
  lease: AcpSharedServerLease
  pending: AcpLeasePendingCalls
  events: AcpLeaseEventDispatcher
  isClosed: () => boolean
  onOverflow: (err: Error) => void
  onAuthAnswered: ((signedIn: boolean) => void) | undefined
  beginCreate: () => ReturnType<typeof createInFlightSessionCreate>
  method: string
  params: unknown
  schema: z.ZodType<T>
  received?: (response: T) => void
  timeoutMs: number | null
  options?: AcpSessionCallOptions
}): Promise<T> {
  if (input.isClosed()) {
    return Promise.reject(new AcpConnectionClosedError())
  }
  let untrack: (() => void) | undefined
  const create = input.method === 'session/new' ? input.beginCreate() : null
  const onId = (id: number): void => {
    untrack = input.pending.trackId(id, create?.onLateReply)
    input.options?.onId?.(id)
  }
  const raw = input.host
    .invoke(
      input.lease,
      input.method,
      input.params,
      input.schema,
      input.onAuthAnswered,
      undefined,
      input.timeoutMs,
      { ...input.options, rejected: undefined, onId }
    )
    .finally(() => untrack?.())
  // Order per-lease settlements behind any paused notifications so end_turn never overtakes chunks.
  const ordered = new Promise<T>((resolve, reject) => {
    raw.then(
      (value) => {
        create?.clear()
        input.events.deliverSettlement(
          () => {
            try {
              input.received?.(value)
              resolve(value)
            } catch (err) {
              reject(err)
            }
          },
          input.isClosed,
          input.onOverflow
        )
      },
      (err: unknown) => {
        if (!input.isClosed()) {
          create?.clear()
        }
        input.events.deliverSettlement(
          () => {
            input.options?.rejected?.(err)
            reject(err)
          },
          input.isClosed,
          input.onOverflow
        )
      }
    )
  })
  return input.pending.track(ordered)
}

export function sendTrackedRawLeaseRequest(input: {
  host: AcpSharedServerHost
  pending: AcpLeasePendingCalls
  isClosed: () => boolean
  method: string
  params: unknown
  timeoutMs: number | null
}): Promise<unknown> {
  if (input.isClosed()) {
    return Promise.reject(new AcpConnectionClosedError())
  }
  let untrack: (() => void) | undefined
  const req = input.host
    .requestRaw(input.method, input.params, input.timeoutMs, (id) => {
      untrack = input.pending.trackId(id)
    })
    .finally(() => untrack?.())
  return input.pending.track(req)
}

export async function closeSharedLease(input: {
  host: AcpSharedServerHost
  closeTimeoutMs: number
  getInFlightCreate: () => InFlightSessionCreate | null
  getCloseSessionId: () => string | null
  onProven: () => void
}): Promise<boolean> {
  const create = input.getInFlightCreate()
  if (create && !input.host.exited) {
    const settled = await awaitBounded(create.done, input.closeTimeoutMs)
    if (!settled && !input.host.exited) {
      return false
    }
  }
  const proven = await closeSharedServerLeaseSession(
    input.host,
    input.getCloseSessionId(),
    input.closeTimeoutMs
  )
  if (!proven && !input.host.exited) {
    return false
  }
  input.onProven()
  return true
}
