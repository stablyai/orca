import { isStructuredWorkerHandle } from '../../../../../../shared/orchestration/workers/structured-worker-handle'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { readAgentSessionRecordStore } from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { structuredMailboxCustody } from '../../../../orchestration/mailbox/routing/structured-session-mail-target'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { chatStatusInTurn } from '../../../../orchestration/terminal-authority/release/worker-auto-release-activity'
import { resolveStructuredWorkerIdentity } from '../../../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import { chatAssigneeSessionId } from '../../../../orchestration/workers/lifecycle/chat-assignee'

type SessionHost = NonNullable<ReturnType<typeof getStructuredAgentSessionHost>>
const inFlightChatTurnInterrupts = new Set<string>()
/** Per-host map bounded by live sessions: remembers an acknowledged turn interrupt until the turn ends or changes. */
const acknowledgedChatTurnInterruptsByHost = new WeakMap<SessionHost, Map<string, string>>()

function acknowledgedTurnsForHost(host: SessionHost): Map<string, string> {
  let map = acknowledgedChatTurnInterruptsByHost.get(host)
  if (!map) {
    map = new Map<string, string>()
    acknowledgedChatTurnInterruptsByHost.set(host, map)
  }
  return map
}

const UNSUPPORTED_TURN_INTERRUPT_PROVIDERS = new Set(['pi'])

function supportsTurnInterruptForSession(sessionId: string): boolean {
  const host = getStructuredAgentSessionHost()
  if (host) {
    return host.mutations.supportsTurnInterrupt(sessionId)
  }
  const provider = readAgentSessionRecordStore()?.getRecord(sessionId)?.provider
  return provider !== undefined && !UNSUPPORTED_TURN_INTERRUPT_PROVIDERS.has(provider)
}

/** Refuse terminal workers and unsupported chat agents before saving or waking anything. */
export function assertInterruptDispatchSupported(db: OrchestrationDb, dispatchId: string): void {
  const dispatch = db.getDispatchContextById(dispatchId)
  if (!dispatch) {
    return
  }
  const assignee = dispatch.assignee_handle
  const chatSessionId = chatAssigneeSessionId(assignee)
  const isChatWorker = chatSessionId !== null || isStructuredWorkerHandle(assignee)
  if (!isChatWorker) {
    throw new OrchestrationError(
      'unsupported_capability',
      "interrupt isn't supported for terminal workers yet; the message was not sent",
      { effectsApplied: false }
    )
  }
  const custody = structuredMailboxCustody(`dispatch:${dispatchId}`, db)
  const sessionId =
    (typeof custody === 'object' ? custody.sessionId : null) ??
    chatSessionId ??
    (assignee ? (resolveStructuredWorkerIdentity(assignee, db)?.sessionId ?? null) : null)
  if (sessionId && !supportsTurnInterruptForSession(sessionId)) {
    throw new OrchestrationError(
      'unsupported_capability',
      'interrupt is not supported for this agent; the message was not sent',
      { effectsApplied: false }
    )
  }
}

/**
 * If the recipient chat Dispatch has a running turn, issue a turn-only interrupt and let the
 * existing idle-edge wake path deliver the saved mail as the next turn. If the provider refuses
 * or the turn already ended, nudge immediately so the saved mail still arrives like normal mail.
 * Idle or unopened chats get normal mail with no interrupt and no cold open.
 */
export function interruptRunningChatWorkerTurnAndNudge(
  db: OrchestrationDb,
  to: string,
  nudge: () => void
): void {
  const custody = structuredMailboxCustody(to, db)
  if (typeof custody !== 'object') {
    nudge()
    return
  }
  const host = getStructuredAgentSessionHost()
  const sessionId = custody.sessionId
  const status = host?.hasSession(sessionId) ? host.readStatusSummary(sessionId)?.status : undefined
  if (!host || !chatStatusInTurn(status)) {
    if (host) {
      acknowledgedTurnsForHost(host).delete(sessionId)
    }
    nudge()
    return
  }
  const acknowledged = acknowledgedTurnsForHost(host)
  const publishedTurnId = host.publishedWork(sessionId)?.activeTurnId ?? undefined
  const key = `${sessionId}:${publishedTurnId ?? 'active'}`
  if (
    inFlightChatTurnInterrupts.has(key) ||
    (publishedTurnId !== undefined && acknowledged.get(sessionId) === publishedTurnId)
  ) {
    return
  }
  inFlightChatTurnInterrupts.add(key)
  void host.mutations
    .interruptTurn(sessionId, host.currentWork, publishedTurnId, acknowledged.get(sessionId))
    .then(
      (outcome) => {
        if (outcome.cancelled && outcome.turnId) {
          acknowledged.set(sessionId, outcome.turnId)
          // Prune evicted sessions so the map stays bounded by live sessions.
          for (const tracked of acknowledged.keys()) {
            if (!host.hasSession(tracked)) {
              acknowledged.delete(tracked)
            }
          }
        }
        if (!outcome.cancelled || !chatStatusInTurn(host.readStatusSummary(sessionId)?.status)) {
          acknowledged.delete(sessionId)
          nudge()
        }
      },
      () => {
        acknowledged.delete(sessionId)
        nudge()
      }
    )
    .finally(() => {
      inFlightChatTurnInterrupts.delete(key)
    })
}
