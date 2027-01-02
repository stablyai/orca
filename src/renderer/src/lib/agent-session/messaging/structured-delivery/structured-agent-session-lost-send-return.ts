import { AGENT_SESSION_CLOSE_LOST_SEND_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { agentSessionWriteNotDoneParts } from '#shared/agent-session/failures/agent-session-refusal-notice'
import { readAgentSessionErrorRefusal } from '#shared/agent-session/failures/agent-session-write-failure'
import { isMethodUnknown } from '#shared/older-versions/hosts-before'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import {
  isRecoverableRemoteRuntimeConnectionError,
  toRemoteRuntimeClientErrorLike
} from '#shared/remote-runtime/remote-runtime-client-error-classification'
import {
  findStructuredAgentSessionPendingSend,
  getStructuredAgentSessionPendingSends,
  subscribeStructuredAgentSessionPendingSendChanges,
  updateStructuredAgentSessionPendingSend,
  type StructuredAgentSessionPendingSend
} from '@/lib/agent-session/messaging/structured-agent-session-pending-sends'
import { isLocalBackendUnavailable } from '@/lib/agent-session/messaging/structured-agent-session-send-attempt'
import {
  readRuntimeHostContact,
  runtimeHostContactRegainedSince,
  subscribeRuntimeHostContactRegained,
  type RuntimeHostContact
} from '@/runtime/hosts/connections/runtime-host-contact-regained'
import { structuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-support'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { waitForOrca } from '@/runtime/orca-away/orca-away-status'
import { handBack, reservations } from './structured-agent-session-send-runtime'
import type { LostSendCheckOptions } from './structured-agent-session-send-dispatch'
import { claimStructuredAgentSessionSendChain } from './structured-agent-session-upload-queue'

type LostSendCheck = { messageIds: Set<string>; ask: () => Promise<void> }
type LocalLostSendAnswer = 'never-admitted' | 'done' | 'backend-away' | 'no-decision'
type LocalLostSendCheck = {
  addDormant: (id: string) => void
  activate: (id: string, onRelease?: () => void) => void
  onBackendReady: () => void
}

const checks = new Map<string, LostSendCheck>()
const localChecks = new Map<string, LocalLostSendCheck>()
let stopSharedBackendReady: (() => void) | null = null
let pendingOrcaWait: Promise<boolean> | null = null

const LOCAL_TARGET: RuntimeClientTarget = { kind: 'local' }
const DEFINITE_LOCAL_STOP_CODES: ReadonlySet<string> = new Set([
  'method_not_supported',
  'structured_agent_session_unsupported',
  'agent_session_identity_required',
  'agent_session_operation_invalid',
  'invalid_argument',
  'unauthorized',
  'forbidden'
])

function unconfirmedSend(
  sessionId: string,
  clientMessageId: string
): StructuredAgentSessionPendingSend | undefined {
  const entry = findStructuredAgentSessionPendingSend(sessionId, clientMessageId)
  return entry?.phase === 'unconfirmed' ? entry : undefined
}

/** Whether the host never took the message and now never will; null when it gave no answer. */
async function closedAsLost(
  target: RuntimeClientTarget,
  sessionId: string,
  clientMessageId: string
): Promise<boolean | null> {
  const support = await structuredAgentSessionHostCapabilityState(
    target,
    AGENT_SESSION_CLOSE_LOST_SEND_RUNTIME_CAPABILITY
  )
  if (support !== 'supported') {
    return support === 'unknown' ? null : false
  }
  try {
    const answer = await callStructuredAgentSession(target, 'agentSession.sendRecorded', {
      sessionId,
      clientMessageId,
      closeIfAbsent: true
    })
    return answer.neverAdmitted === true
  } catch (error) {
    return isRecoverableRemoteRuntimeConnectionError(toRemoteRuntimeClientErrorLike(error))
      ? null
      : false
  }
}

async function closedAsLostLocal(
  sessionId: string,
  clientMessageId: string
): Promise<LocalLostSendAnswer> {
  const support = await structuredAgentSessionHostCapabilityState(
    LOCAL_TARGET,
    AGENT_SESSION_CLOSE_LOST_SEND_RUNTIME_CAPABILITY
  )
  if (support !== 'supported') {
    return support === 'unknown' ? 'backend-away' : 'done'
  }
  try {
    const answer = await callStructuredAgentSession(LOCAL_TARGET, 'agentSession.sendRecorded', {
      sessionId,
      clientMessageId,
      closeIfAbsent: true
    })
    return answer.neverAdmitted ? 'never-admitted' : answer.recorded ? 'done' : 'no-decision'
  } catch (error) {
    if (isLocalBackendUnavailable(error)) {
      return 'backend-away'
    }
    const code = toRemoteRuntimeClientErrorLike(error).code
    const refusalCode = readAgentSessionErrorRefusal(error)?.code
    return isMethodUnknown(error) ||
      (code && DEFINITE_LOCAL_STOP_CODES.has(code)) ||
      (refusalCode && DEFINITE_LOCAL_STOP_CODES.has(refusalCode))
      ? 'done'
      : 'no-decision'
  }
}

function claimChainWaiter(sessionId: string): () => void {
  const { promise, resolve } = Promise.withResolvers<void>()
  claimStructuredAgentSessionSendChain(sessionId, promise)
  return resolve
}

function flushDeferredStops(sessionId: string): void {
  for (const entry of getStructuredAgentSessionPendingSends(sessionId)) {
    if (entry.checkingLostSend) {
      return
    }
    if (!entry.issued) {
      reservations.get(entry.clientMessageId)?.flushDeferredStop?.()
    }
  }
}

function waitForLocalBackendGap(): Promise<boolean> {
  const waiting = (pendingOrcaWait ??= waitForOrca().finally(() => {
    if (pendingOrcaWait === waiting) {
      pendingOrcaWait = null
    }
  }))
  return waiting
}

function syncSharedBackendReady(): void {
  if (localChecks.size === 0) {
    stopSharedBackendReady?.()
    stopSharedBackendReady = null
    pendingOrcaWait = null
    return
  }
  stopSharedBackendReady ??=
    globalThis.window?.api?.agentStatus?.onBackendReady?.(() => {
      for (const check of Array.from(localChecks.values())) {
        check.onBackendReady()
      }
    }) ?? null
}

function ensureLocalCheck(sessionId: string): LocalLostSendCheck {
  const existing = localChecks.get(sessionId)
  if (existing) {
    return existing
  }
  const activeIds = new Set<string>()
  const dormantIds = new Set<string>()
  const waiters = new Map<string, () => void>()
  let generation = 0
  let activeRun: number | null = null
  let closed = false

  const releaseId = (id: string): void => {
    flushDeferredStops(sessionId)
    const release = waiters.get(id)
    waiters.delete(id)
    release?.()
  }

  const cleanupIfEmpty = (): void => {
    if (closed || activeIds.size > 0 || dormantIds.size > 0) {
      return
    }
    closed = true
    generation += 1
    activeRun = null
    stopPending()
    if (localChecks.get(sessionId) === check) {
      localChecks.delete(sessionId)
    }
    syncSharedBackendReady()
  }

  const promote = (ids: readonly string[], releaseFor: (id: string) => () => void): void => {
    const candidates = new Set([...activeIds, ...dormantIds, ...ids])
    dormantIds.clear()
    const ordered = getStructuredAgentSessionPendingSends(sessionId).filter(
      (entry) => entry.phase === 'unconfirmed' && candidates.has(entry.clientMessageId)
    )
    const prev = new Set(activeIds)
    activeIds.clear()
    for (const entry of ordered) {
      const id = entry.clientMessageId
      activeIds.add(id)
      if (!prev.has(id)) {
        waiters.set(id, releaseFor(id))
        if (!entry.checkingLostSend) {
          updateStructuredAgentSessionPendingSend(sessionId, id, { checkingLostSend: true })
        }
      }
    }
  }

  const runAsk = async (run: number): Promise<void> => {
    if (closed || run !== generation || activeRun === run) {
      return
    }
    activeRun = run
    try {
      // Also visits ids added meanwhile. One at a time, so several come back in the order they were sent.
      for (const id of activeIds) {
        if (closed || run !== generation) {
          return
        }
        let answer: LocalLostSendAnswer
        for (;;) {
          answer = unconfirmedSend(sessionId, id) ? await closedAsLostLocal(sessionId, id) : 'done'
          if (closed || run !== generation) {
            return
          }
          if (answer !== 'backend-away') {
            break
          }
          const returned = await waitForLocalBackendGap()
          if (closed || run !== generation) {
            return
          }
          if (!returned) {
            answer = 'no-decision'
            break
          }
        }
        const entries = getStructuredAgentSessionPendingSends(sessionId)
        const index = entries.findIndex((item) => item.clientMessageId === id)
        const entry = entries[index]?.phase === 'unconfirmed' ? entries[index] : undefined
        activeIds.delete(id)
        if (!entry) {
          releaseId(id)
          continue
        }
        if (answer === 'never-admitted') {
          handBack(
            entry,
            ['unreachable', ...agentSessionWriteNotDoneParts('composer-send')],
            undefined,
            { independent: true }
          )
          for (const follower of entries.slice(index + 1)) {
            if (follower.issued) {
              break
            }
            const reservation = reservations.get(follower.clientMessageId)
            if (follower.uploadState === 'failed') {
              reservation?.flushDeferredStop?.()
            } else {
              reservation?.returnAfterLoss?.()
            }
          }
          releaseId(id)
          continue
        }
        if (answer === 'no-decision') {
          dormantIds.add(id)
        }
        if (entry.checkingLostSend) {
          updateStructuredAgentSessionPendingSend(sessionId, id, { checkingLostSend: undefined })
        }
        releaseId(id)
      }
    } finally {
      if (activeRun === run) {
        activeRun = null
      }
    }
    if (run === generation) {
      cleanupIfEmpty()
    }
  }

  const check: LocalLostSendCheck = {
    addDormant: (id) => {
      if (!activeIds.has(id) && unconfirmedSend(sessionId, id)) {
        dormantIds.add(id)
      }
    },
    activate: (id, onRelease) => {
      promote([id], (item) => (item === id && onRelease ? onRelease : claimChainWaiter(sessionId)))
      void runAsk(generation)
    },
    onBackendReady: () => {
      if (closed) {
        return
      }
      promote([], () => claimChainWaiter(sessionId))
      if (activeIds.size > 0) {
        generation += 1
        void runAsk(generation)
      } else {
        cleanupIfEmpty()
      }
    }
  }

  const stopPending = subscribeStructuredAgentSessionPendingSendChanges(sessionId, () => {
    for (const id of Array.from(dormantIds)) {
      if (!unconfirmedSend(sessionId, id)) {
        dormantIds.delete(id)
      }
    }
    for (const id of Array.from(activeIds)) {
      if (!unconfirmedSend(sessionId, id)) {
        activeIds.delete(id)
        releaseId(id)
      }
    }
    cleanupIfEmpty()
  })

  localChecks.set(sessionId, check)
  syncSharedBackendReady()
  return check
}

/** Returns an unconfirmed message its host never took: asked now, then at each reconnect until answered. */
export function returnStructuredAgentSessionSendIfLost(
  sessionId: string,
  clientMessageId: string,
  target: RuntimeClientTarget,
  options?: LostSendCheckOptions
): boolean {
  if (target.kind === 'local') {
    if (!globalThis.window?.api?.orcaAway || !unconfirmedSend(sessionId, clientMessageId)) {
      return false
    }
    const check = ensureLocalCheck(sessionId)
    if (!options?.backendLost) {
      check.addDormant(clientMessageId)
      return false
    }
    check.activate(clientMessageId, options.onRelease)
    return true
  }
  const running = checks.get(sessionId)
  if (running) {
    running.messageIds.add(clientMessageId)
    void running.ask()
    return false
  }
  const { environmentId } = target
  const messageIds = new Set([clientMessageId])
  let asking = false
  const ask = async (): Promise<void> => {
    if (asking) {
      return
    }
    asking = true
    try {
      // Also visits ids added meanwhile. One at a time, so several come back in the order they were sent.
      for (const id of messageIds) {
        let contact: RuntimeHostContact
        let lost: boolean | null
        do {
          contact = readRuntimeHostContact(environmentId)
          lost = unconfirmedSend(sessionId, id) ? await closedAsLost(target, sessionId, id) : false
        } while (lost === null && runtimeHostContactRegainedSince(contact, environmentId))
        if (lost === null) {
          return
        }
        const entry = unconfirmedSend(sessionId, id)
        if (entry && lost) {
          handBack(entry, ['unreachable', ...agentSessionWriteNotDoneParts('composer-send')])
        }
        messageIds.delete(id)
      }
    } finally {
      asking = false
    }
    stopContact()
    checks.delete(sessionId)
  }
  const stopContact = subscribeRuntimeHostContactRegained(environmentId, () => void ask())
  checks.set(sessionId, { messageIds, ask })
  void ask()
  return false
}
