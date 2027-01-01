import { AGENT_SESSION_CLOSE_LOST_SEND_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { agentSessionWriteNotDoneParts } from '#shared/agent-session/failures/agent-session-refusal-notice'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import {
  isRecoverableRemoteRuntimeConnectionError,
  toRemoteRuntimeClientErrorLike
} from '#shared/remote-runtime/remote-runtime-client-error-classification'
import {
  findStructuredAgentSessionPendingSend,
  subscribeStructuredAgentSessionPendingSendChanges,
  updateStructuredAgentSessionPendingSend,
  type StructuredAgentSessionPendingSend
} from '@/lib/agent-session/messaging/structured-agent-session-pending-sends'
import {
  readRuntimeHostContact,
  runtimeHostContactRegainedSince,
  subscribeRuntimeHostContactRegained,
  type RuntimeHostContact
} from '@/runtime/hosts/connections/runtime-host-contact-regained'
import { structuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-support'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { handBack } from './structured-agent-session-send-runtime'
import type { LostSendCheckResolution } from './structured-agent-session-send-dispatch'

type LostSendCheckAnswer = 'recorded' | 'never-admitted' | 'unsupported' | null

type LostSendCheck = {
  add: (clientMessageId: string, onSettled?: (result: LostSendCheckResolution) => void) => void
  ask: () => Promise<void>
}

const checks = new Map<string, LostSendCheck>()

const UNSUPPORTED_LOCAL_CHECK_CODES: ReadonlySet<string> = new Set([
  'method_not_found',
  'method_not_supported',
  'structured_agent_session_unsupported'
])

function hasLocalBackend(): boolean {
  return Boolean(globalThis.window?.api?.orcaAway)
}

function checkKey(target: RuntimeClientTarget, sessionId: string): string {
  return target.kind === 'local' ? `local:${sessionId}` : `env:${target.environmentId}:${sessionId}`
}

function unconfirmedSend(
  sessionId: string,
  clientMessageId: string
): StructuredAgentSessionPendingSend | undefined {
  const entry = findStructuredAgentSessionPendingSend(sessionId, clientMessageId)
  return entry?.phase === 'unconfirmed' ? entry : undefined
}

/** Whether the host recorded the message or closed it as never taken; null when it gave no answer. */
async function closedAsLost(
  target: RuntimeClientTarget,
  sessionId: string,
  clientMessageId: string
): Promise<LostSendCheckAnswer> {
  const support = await structuredAgentSessionHostCapabilityState(
    target,
    AGENT_SESSION_CLOSE_LOST_SEND_RUNTIME_CAPABILITY
  )
  if (support !== 'supported') {
    return support === 'unknown' ? null : 'unsupported'
  }
  try {
    const answer = await callStructuredAgentSession(target, 'agentSession.sendRecorded', {
      sessionId,
      clientMessageId,
      closeIfAbsent: true
    })
    return answer.neverAdmitted === true
      ? 'never-admitted'
      : answer.recorded === true
        ? 'recorded'
        : null
  } catch (error) {
    const like = toRemoteRuntimeClientErrorLike(error)
    if (target.kind === 'local') {
      return like.code !== undefined && UNSUPPORTED_LOCAL_CHECK_CODES.has(like.code)
        ? 'unsupported'
        : null
    }
    return isRecoverableRemoteRuntimeConnectionError(like) ? null : 'unsupported'
  }
}

/** Returns an unconfirmed message its host never took: asked now, then on reconnect until answered. */
export function returnStructuredAgentSessionSendIfLost(
  sessionId: string,
  clientMessageId: string,
  target: RuntimeClientTarget,
  onSettled?: (result: LostSendCheckResolution) => void
): boolean {
  const local = target.kind === 'local'
  if (local && !hasLocalBackend()) {
    return false
  }
  if (!unconfirmedSend(sessionId, clientMessageId)) {
    return false
  }
  const key = checkKey(target, sessionId)
  const running = checks.get(key)
  if (running) {
    running.add(clientMessageId, local ? onSettled : undefined)
    void running.ask()
    return local
  }

  const messageIds = new Set<string>()
  const waiters = new Map<string, Set<(result: LostSendCheckResolution) => void>>()
  let generation = 0
  let activeRun: number | null = null
  let lastIncarnation: string | undefined
  let closed = false

  const resolveWaiter = (id: string, result: LostSendCheckResolution): void => {
    const callbacks = waiters.get(id)
    if (callbacks) {
      waiters.delete(id)
      for (const callback of Array.from(callbacks)) {
        callback(result)
      }
    }
  }

  const cleanupIfEmpty = (): void => {
    if (closed || messageIds.size > 0) {
      return
    }
    closed = true
    generation += 1
    activeRun = null
    stopContact()
    stopPending()
    if (checks.get(key) === check) {
      checks.delete(key)
    }
  }

  const add = (id: string, listener?: (result: LostSendCheckResolution) => void): void => {
    if (listener) {
      let callbacks = waiters.get(id)
      if (!callbacks) {
        callbacks = new Set()
        waiters.set(id, callbacks)
      }
      callbacks.add(listener)
    }
    if (messageIds.has(id)) {
      return
    }
    messageIds.add(id)
    if (local) {
      const entry = unconfirmedSend(sessionId, id)
      if (entry && !entry.checkingLostSend) {
        updateStructuredAgentSessionPendingSend(sessionId, id, { checkingLostSend: true })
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
      for (const id of messageIds) {
        if (closed || run !== generation) {
          return
        }
        let contact: RuntimeHostContact | undefined
        let answer: LostSendCheckAnswer
        do {
          contact =
            target.kind === 'environment' ? readRuntimeHostContact(target.environmentId) : undefined
          answer = unconfirmedSend(sessionId, id)
            ? await closedAsLost(target, sessionId, id)
            : 'recorded'
          if (closed || run !== generation) {
            return
          }
        } while (
          answer === null &&
          target.kind === 'environment' &&
          contact !== undefined &&
          runtimeHostContactRegainedSince(contact, target.environmentId)
        )
        if (answer === null) {
          return
        }
        const entry = unconfirmedSend(sessionId, id)
        if (!entry) {
          messageIds.delete(id)
          resolveWaiter(id, 'settled')
          continue
        }
        if (answer === 'never-admitted') {
          messageIds.delete(id)
          handBack(
            entry,
            ['unreachable', ...agentSessionWriteNotDoneParts('composer-send')],
            undefined,
            { independent: true }
          )
          resolveWaiter(id, 'returned')
        } else {
          messageIds.delete(id)
          if (local && entry.checkingLostSend) {
            updateStructuredAgentSessionPendingSend(sessionId, id, {
              checkingLostSend: undefined
            })
          }
          resolveWaiter(id, answer === 'recorded' ? 'recorded' : 'settled')
        }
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

  const check: LostSendCheck = {
    add,
    ask: () => runAsk(generation)
  }

  const stopPending = subscribeStructuredAgentSessionPendingSendChanges(sessionId, () => {
    for (const id of Array.from(messageIds)) {
      if (!unconfirmedSend(sessionId, id)) {
        messageIds.delete(id)
        resolveWaiter(id, 'settled')
      }
    }
    cleanupIfEmpty()
  })

  const stopContact = local
    ? (globalThis.window?.api?.agentStatus?.onBackendReady?.((incarnation) => {
        if (closed || (incarnation && incarnation === lastIncarnation)) {
          return
        }
        if (incarnation) {
          lastIncarnation = incarnation
        }
        generation += 1
        void runAsk(generation)
      }) ?? (() => {}))
    : subscribeRuntimeHostContactRegained(target.environmentId, () => void runAsk(generation))

  checks.set(key, check)
  add(clientMessageId, local ? onSettled : undefined)
  void runAsk(generation)
  return local
}
