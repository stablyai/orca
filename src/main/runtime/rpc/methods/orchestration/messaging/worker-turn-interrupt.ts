import { isStructuredWorkerHandle } from '../../../../../../shared/orchestration/workers/structured-worker-handle'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { readAgentSessionRecordStore } from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { DispatchContextRow } from '../../../../orchestration/db/orchestration-records'
import { structuredMailboxCustody } from '../../../../orchestration/mailbox/routing/structured-session-mail-target'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { chatStatusInTurn } from '../../../../orchestration/terminal-authority/release/worker-auto-release-activity'
import { resolveStructuredWorkerIdentity } from '../../../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import { chatAssigneeSessionId } from '../../../../orchestration/workers/lifecycle/chat-assignee'
import type { RpcContext } from '../../../core'
import { assertDispatchMailboxDeliverable } from './recipient-routing'
import type { SendRecipientWarning } from './send-recipient-warning'

type SessionHost = NonNullable<ReturnType<typeof getStructuredAgentSessionHost>>
const MAX_ACKNOWLEDGED_SESSIONS = 256
const inFlightChatTurnInterrupts = new Set<string>()
/** Per-host bounded O(1) map remembering an acknowledged turn interrupt until the turn ends or changes. */
const acknowledgedChatTurnInterruptsByHost = new WeakMap<SessionHost, Map<string, string>>()

const SUPPORTED_TURN_INTERRUPT_PROVIDERS = new Set(['claude', 'codex'])

function acknowledgedTurnsForHost(host: SessionHost): Map<string, string> {
  let map = acknowledgedChatTurnInterruptsByHost.get(host)
  if (!map) {
    map = new Map<string, string>()
    acknowledgedChatTurnInterruptsByHost.set(host, map)
  }
  return map
}

function recordAcknowledgedTurn(
  acknowledged: Map<string, string>,
  sessionId: string,
  turnId: string
): void {
  acknowledged.delete(sessionId)
  acknowledged.set(sessionId, turnId)
  if (acknowledged.size > MAX_ACKNOWLEDGED_SESSIONS) {
    const oldest = acknowledged.keys().next().value
    if (oldest !== undefined) {
      acknowledged.delete(oldest)
    }
  }
}

function supportsTurnInterruptForSession(sessionId: string): boolean {
  const host = getStructuredAgentSessionHost()
  if (host) {
    return host.mutations.supportsTurnInterrupt(sessionId)
  }
  const provider = readAgentSessionRecordStore()?.getRecord(sessionId)?.provider
  return provider !== undefined && SUPPORTED_TURN_INTERRUPT_PROVIDERS.has(provider)
}

function isChatDispatch(dispatch: DispatchContextRow): boolean {
  return (
    chatAssigneeSessionId(dispatch.assignee_handle) !== null ||
    isStructuredWorkerHandle(dispatch.assignee_handle)
  )
}

export function terminalWorkerInterruptDispatch(
  db: OrchestrationDb,
  dispatchId: string
): DispatchContextRow | undefined {
  const dispatch = db.getDispatchContextById(dispatchId)
  return dispatch && !isChatDispatch(dispatch) ? dispatch : undefined
}

export async function interruptTerminalSend(
  { runtime, signal, revalidateLegacyCoordinator }: RpcContext,
  db: OrchestrationDb,
  dispatch: DispatchContextRow,
  warnings: SendRecipientWarning[]
): Promise<void> {
  assertDispatchMailboxDeliverable(runtime, db, dispatch.id)
  const confirmed = await runtime.interruptTerminalWorkerTurn(dispatch, {
    signal,
    revalidateSender: revalidateLegacyCoordinator
  })
  if (!confirmed) {
    warnings.push({
      code: 'interrupt_not_confirmed',
      recipient: `dispatch:${dispatch.id}`,
      message: 'Interrupt not confirmed; sent as normal mail.'
    })
  }
}

/** Refuse unsupported chat agents before saving or waking anything. */
export function assertInterruptDispatchSupported(db: OrchestrationDb, dispatchId: string): void {
  const dispatch = db.getDispatchContextById(dispatchId)
  if (!dispatch || !isChatDispatch(dispatch)) {
    return
  }
  const assignee = dispatch.assignee_handle
  const chatSessionId = chatAssigneeSessionId(assignee)
  const custody = structuredMailboxCustody(`dispatch:${dispatchId}`, db)
  const sessionId =
    (typeof custody === 'object' ? custody.sessionId : null) ??
    chatSessionId ??
    (assignee ? (resolveStructuredWorkerIdentity(assignee, db)?.sessionId ?? null) : null)
  if (sessionId && !supportsTurnInterruptForSession(sessionId)) {
    throw new OrchestrationError(
      'unsupported_capability',
      "interrupt isn't supported for this agent yet; the message was not sent",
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
  const publishedTurnId = host.publishedWork(sessionId)?.activeTurn?.turnId ?? undefined
  const activeKey = `${sessionId}:active`
  const key = publishedTurnId !== undefined ? `${sessionId}:${publishedTurnId}` : activeKey
  if (
    inFlightChatTurnInterrupts.has(key) ||
    inFlightChatTurnInterrupts.has(activeKey) ||
    (publishedTurnId !== undefined && acknowledged.get(sessionId) === publishedTurnId)
  ) {
    return
  }
  inFlightChatTurnInterrupts.add(key)
  void host.mutations
    .interruptTurn(sessionId, host.currentWork, publishedTurnId, acknowledged.get(sessionId))
    .then(
      (outcome) => {
        const currentTurnId = host.publishedWork(sessionId)?.activeTurn?.turnId ?? undefined
        if (
          outcome.cancelled &&
          outcome.turnId &&
          (currentTurnId === undefined || currentTurnId === outcome.turnId)
        ) {
          recordAcknowledgedTurn(acknowledged, sessionId, outcome.turnId)
        }
        const stillInTurn = chatStatusInTurn(host.readStatusSummary(sessionId)?.status)
        if (!outcome.cancelled || !stillInTurn) {
          const ownedTurnId = outcome.turnId ?? publishedTurnId
          if (
            !stillInTurn ||
            (ownedTurnId !== undefined && acknowledged.get(sessionId) === ownedTurnId)
          ) {
            acknowledged.delete(sessionId)
          }
          nudge()
        }
      },
      () => {
        const stillInTurn = chatStatusInTurn(host.readStatusSummary(sessionId)?.status)
        if (
          !stillInTurn ||
          (publishedTurnId !== undefined && acknowledged.get(sessionId) === publishedTurnId)
        ) {
          acknowledged.delete(sessionId)
        }
        nudge()
      }
    )
    .finally(() => {
      inFlightChatTurnInterrupts.delete(key)
    })
}
