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
  isClosed: () => boolean
  isClosing: () => boolean
  sessions: AcpLeaseSessionTracker
  closeOrphanSession: (id: string) => Promise<boolean>
  onOrphanSettled: () => void
  unresolvedCreates: Set<InFlightSessionCreate>
}): {
  onLateReply: (result: unknown, hasResult: boolean) => void
  clear: () => void
} {
  let settle = (): void => {}
  const done = new Promise<void>((resolve) => {
    settle = resolve
  })
  const entry: InFlightSessionCreate = { done, settle }
  input.unresolvedCreates.add(entry)
  const finish = (): void => {
    if (input.unresolvedCreates.delete(entry)) {
      settle()
    }
  }
  const notifyClean = (): void => {
    const busy = input.isClosing() || input.unresolvedCreates.size > 0 || input.sessions.size > 0
    if (input.isClosed() && !busy && (!input.host.closed || input.host.exited)) {
      input.onOrphanSettled()
    }
  }
  return {
    clear: finish,
    onLateReply: (result, hasResult) => {
      if (hasResult) {
        const sid = extractSessionIdFromResult(result)
        if (!sid) {
          // Late success with missing/empty sessionId leaves an uncloseable orphan; retire root.
          input.host.retireForOrphan()
          return
        }
        const owned = input.sessions.add(sid)
        finish()
        if (owned && !input.isClosing() && !input.host.closed) {
          void input.closeOrphanSession(sid).then((closed) => {
            if (closed) {
              notifyClean()
            } else if (!input.host.exited) {
              input.host.drain()
            }
          })
        } else if (!owned) {
          notifyClean()
        }
        return
      }
      finish()
      notifyClean()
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
  startedSessionId?: string
}): Promise<T> {
  if (input.isClosed()) {
    return Promise.reject(new AcpConnectionClosedError())
  }
  const turns =
    input.method === 'session/prompt' && input.startedSessionId && !input.options?.onId
      ? input.host.turnsFor?.(input.startedSessionId)
      : undefined
  if (turns) {
    return turns.track((onId) =>
      invokeOrderedLeaseCall({ ...input, options: { ...input.options, onId } })
    )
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
        if (!sid) {
          // Empty sessionId on session/new is unrecoverable; keep create unresolved and retire root.
          input.host.retireForOrphan()
          const invalid = new AcpInvalidResponseError('Invalid ACP response: session/new', value)
          input.events.deliverSettlement(
            () => {
              input.options?.rejected?.(invalid)
              reject(invalid)
            },
            invalid,
            input.isClosed,
            input.onOverflow
          )
          return
        }
        input.onCreatedSessionId(sid)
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

export function sendTrackedRawLeaseRequest(
  host: AcpSharedServerHost,
  pending: AcpLeasePendingCalls,
  isClosed: () => boolean,
  method: string,
  params: unknown,
  timeoutMs: number | null
): Promise<unknown> {
  if (isClosed()) {
    return Promise.reject(new AcpConnectionClosedError())
  }
  let untrack: (() => void) | undefined
  const req = host
    .requestRaw(method, params, timeoutMs, (id) => {
      untrack = pending.trackId(id)
    })
    .finally(() => untrack?.())
  return pending.track(req)
}

async function proveViaRetiredRoot(host: AcpSharedServerHost): Promise<boolean> {
  if (host.exited) {
    return true
  }
  // Never hang lease.close() on a stuck transport-loss stop; retirement-driven stops settle via waitForStop.
  if (host.closed) {
    return host.lostBeforeExit ? false : host.waitForStop()
  }
  return host.retireForUnprovenClose()
}

export async function closeSharedLease(input: {
  host: AcpSharedServerHost
  closeTimeoutMs: number
  unresolvedCreates: Set<InFlightSessionCreate>
  sessions: AcpLeaseSessionTracker
  handedOff?: boolean
  onProven: () => void
}): Promise<boolean> {
  if (input.handedOff) {
    input.sessions.clear()
    input.onProven()
    return true
  }
  let createsSettled = true
  for (const create of Array.from(input.unresolvedCreates)) {
    if (input.host.exited) {
      break
    }
    if (input.host.closed) {
      createsSettled = false
      break
    }
    const settled = await awaitBounded(create.done, input.closeTimeoutMs)
    if (!settled && !input.host.exited) {
      createsSettled = false
      break
    }
  }
  if (input.unresolvedCreates.size > 0 && !input.host.exited) {
    createsSettled = false
  }
  const proven = createsSettled
    ? await input.sessions.closeAll(input.host, input.closeTimeoutMs)
    : false
  if (!proven && !input.host.exited) {
    const exited = await proveViaRetiredRoot(input.host)
    if (!exited && !input.host.exited) {
      return false
    }
  }
  input.onProven()
  return true
}
