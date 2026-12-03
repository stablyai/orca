// Ordered per-lease RPC dispatch and in-flight session/new orphan cleanup for AcpSharedServerLease.
import type { z } from 'zod'
import type { AcpSessionCallOptions } from '../protocol/acp-session-call'
import {
  AcpAgentError,
  AcpAuthRequiredError,
  AcpConnectionClosedError,
  AcpInvalidResponseError
} from '../transport/acp-errors'
import type { AcpSharedServerLease } from './acp-shared-server-lease'
import {
  awaitBounded,
  extractSessionIdFromResult,
  type AcpLeaseSessionTracker
} from './acp-shared-server-lease-session-open'
import type { AcpLeaseEventDispatcher, AcpLeasePendingCalls } from './acp-shared-server-lease-state'
import type { AcpSharedServerHost } from './acp-shared-server-types'

export type InFlightSessionCreate = {
  done: Promise<void>
  settle: () => void
}

export function createInFlightSessionCreate(input: {
  host: AcpSharedServerHost
  isClosing: () => boolean
  sessions: AcpLeaseSessionTracker
  closeOrphanSession: (id: string) => Promise<boolean>
  onOrphanSettled: () => void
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
      const owned = sid ? input.sessions.add(sid) : false
      finish()
      if (owned && sid && !input.isClosing() && !input.host.closed) {
        void input.closeOrphanSession(sid).then((closed) => {
          if (closed) {
            input.onOrphanSettled()
          }
        })
      } else if (!owned) {
        input.onOrphanSettled()
      }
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
  onCreatedSessionId: (id: string) => boolean
  closeOrphanSession: (id: string) => void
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
  let settled = false
  let wireSent = false
  const create = input.method === 'session/new' ? input.beginCreate() : null
  const onId = (id: number): void => {
    wireSent = true
    untrack = input.pending.trackId(id, create?.onLateReply)
    input.options?.onId?.(id)
  }
  // Deliver settlements synchronously from the frame parser (or enqueue in FIFO order while paused)
  // so a same-chunk session/update never overtakes an earlier prompt's end_turn response.
  const ordered = new Promise<T>((resolve, reject) => {
    const onWireReceived = (value: T): void => {
      if (settled) {
        return
      }
      settled = true
      untrack?.()
      if (create) {
        const sid = extractSessionIdFromResult(value)
        if (sid) {
          input.onCreatedSessionId(sid)
        }
        create.clear()
      }
      input.events.deliverSettlement(
        () => {
          try {
            input.received?.(value)
            resolve(value)
          } catch (err) {
            reject(err)
          }
        },
        value,
        input.isClosed,
        input.onOverflow
      )
    }
    const onWireRejected = (err: unknown): void => {
      if (settled) {
        return
      }
      settled = true
      untrack?.()
      if (create) {
        if (!wireSent) {
          create.clear()
        } else if (err instanceof AcpInvalidResponseError) {
          const sid = extractSessionIdFromResult(err.data)
          if (sid) {
            if (input.onCreatedSessionId(sid)) {
              input.closeOrphanSession(sid)
            }
            create.clear()
          } else {
            // Unrecoverable session/new response may leave a live orphan; retire the root and keep close unproven.
            input.host.retireForOrphan()
          }
        } else if (
          err instanceof AcpAgentError ||
          err instanceof AcpAuthRequiredError ||
          input.host.exited
        ) {
          create.clear()
        }
      }
      input.events.deliverSettlement(
        () => {
          input.options?.rejected?.(err)
          reject(err)
        },
        err,
        input.isClosed,
        input.onOverflow
      )
    }
    const raw = input.host.invoke(
      input.lease,
      input.method,
      input.params,
      input.schema,
      input.onAuthAnswered,
      onWireReceived,
      input.timeoutMs,
      { ...input.options, rejected: onWireRejected, onId }
    )
    raw.then(
      () => untrack?.(),
      (err: unknown) => {
        untrack?.()
        onWireRejected(err)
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
  sessions: AcpLeaseSessionTracker
  onProven: () => void
}): Promise<boolean> {
  const create = input.getInFlightCreate()
  if (create && !input.host.exited) {
    if (input.host.closed) {
      return false
    }
    const settled = await awaitBounded(create.done, input.closeTimeoutMs)
    if (!settled && !input.host.exited) {
      return false
    }
  }
  const proven = await input.sessions.closeAll(input.host, input.closeTimeoutMs)
  if (!proven && !input.host.exited) {
    return false
  }
  input.onProven()
  return true
}
