import {
  INTERRUPT_UNAVAILABLE,
  type SendInterruptStatus
} from '../../../../../../shared/rpc-contract/orchestration/orchestration-params'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { sendFederatedControlMail } from '../../../../orchestration/legacy-remote-home/send-control-mail'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { structuredMailboxCustody } from '../../../../orchestration/mailbox/routing/structured-session-mail-target'
import { chatStatusInTurn } from '../../../../orchestration/terminal-authority/release/worker-auto-release-activity'

type SessionHost = NonNullable<ReturnType<typeof getStructuredAgentSessionHost>>
const MAX_ACKNOWLEDGED_SESSIONS = 256
const inFlightChatTurnInterrupts = new Set<string>()
const pendingInterruptMail = new Map<string, () => void>()
/** Per-host bounded O(1) map remembering an acknowledged turn interrupt until the turn ends or changes. */
const acknowledgedChatTurnInterruptsByHost = new WeakMap<SessionHost, Map<string, string>>()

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

export function withUnavailableSendInterrupt<T extends object>(
  receipt: T,
  interrupt: boolean | undefined
): T & { interrupt?: SendInterruptStatus } {
  return interrupt ? { ...receipt, interrupt: INTERRUPT_UNAVAILABLE } : receipt
}

export function notifyPendingInterruptMail(messageId: string): boolean {
  const pending = pendingInterruptMail.get(messageId)
  pending?.()
  return pending !== undefined
}

/** The legacy control relay can only carry ordinary mail. */
export function sendWorkerControlMail(
  args: Parameters<typeof sendFederatedControlMail>[0]
): unknown {
  const { params } = args
  return params.interrupt
    ? sendFederatedControlMail({
        ...args,
        params: { ...params, interrupt: undefined },
        withSendWarnings: (receipt) =>
          args.withSendWarnings(withUnavailableSendInterrupt(receipt, true))
      })
    : sendFederatedControlMail(args)
}

/**
 * If the recipient chat Dispatch has a running turn, issue a turn-only interrupt and let the
 * existing idle-edge wake path deliver the saved mail as the next turn. If the provider refuses
 * or the turn already ended, nudge immediately so the saved mail still arrives like normal mail.
 * Idle or unopened chats get normal mail with no interrupt and no cold open. Mail no chat holds
 * goes to `interruptTerminal`, which nudges.
 */
export function interruptWorkerTurnAndNudge(
  db: OrchestrationDb,
  { addressed, mailbox }: { addressed: string; mailbox: string },
  nudge: () => void,
  interruptTerminal: (nudge: () => void) => SendInterruptStatus,
  messageId?: string
): SendInterruptStatus {
  const custody = structuredMailboxCustody(mailbox, db)
  if (typeof custody !== 'object') {
    return interruptTerminal(nudge)
  }
  if (custody.dispatchId === null || addressed !== `dispatch:${custody.dispatchId}`) {
    nudge()
    return INTERRUPT_UNAVAILABLE
  }
  const host = getStructuredAgentSessionHost()
  const sessionId = custody.sessionId
  const status = host?.hasSession(sessionId) ? host.readStatusSummary(sessionId)?.status : undefined
  if (!host || !chatStatusInTurn(status)) {
    if (host) {
      acknowledgedTurnsForHost(host).delete(sessionId)
    }
    nudge()
    return INTERRUPT_UNAVAILABLE
  }
  const acknowledged = acknowledgedTurnsForHost(host)
  const publishedTurnId = host.publishedWork(sessionId)?.activeTurn?.turnId ?? undefined
  const activeKey = `${sessionId}:active`
  const key = publishedTurnId !== undefined ? `${sessionId}:${publishedTurnId}` : activeKey
  if (publishedTurnId !== undefined && acknowledged.get(sessionId) === publishedTurnId) {
    return 'stopped current turn'
  }
  if (inFlightChatTurnInterrupts.has(key) || inFlightChatTurnInterrupts.has(activeKey)) {
    return 'stop requested'
  }
  if (!host.mutations.supportsTurnInterrupt(sessionId)) {
    nudge()
    return INTERRUPT_UNAVAILABLE
  }
  let notified = false
  const deliver = () => {
    if (!notified) {
      nudge()
      notified = true
    }
  }
  if (messageId) {
    pendingInterruptMail.set(messageId, deliver)
  }
  inFlightChatTurnInterrupts.add(key)
  void host.mutations
    .interruptTurn(sessionId, host.currentWork, publishedTurnId, acknowledged.get(sessionId))
    .then(
      (outcome) => {
        const currentTurnId = host.publishedWork(sessionId)?.activeTurn?.turnId ?? undefined
        if (
          outcome.cancelled &&
          !outcome.requestOnly &&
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
          deliver()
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
        deliver()
      }
    )
    .finally(() => {
      inFlightChatTurnInterrupts.delete(key)
      if (messageId) {
        pendingInterruptMail.delete(messageId)
      }
    })
  return 'stop requested'
}
