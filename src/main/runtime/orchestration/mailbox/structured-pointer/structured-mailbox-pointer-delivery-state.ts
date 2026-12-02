import type { OrchestrationDb } from '../../db/orchestration-db'
import type { OrchestrationMessageWaiter } from '../terminal-pointer/mailbox-pointer-eligibility'
import type { StructuredPointerDeliveryDependencies } from './structured-mailbox-pointer-host-contract'
import type { QueuedMessageOwed } from '../../../../native-chat/agent-session-journal/queued-messages/queued-message-consume-error'
import {
  orchestrationMailNotice,
  type AgentMessageSource
} from '../../../../../shared/agent-session/journal/agent-session-message-source'
import { ownerAdjustedOwed } from '../../structured-mail-owner-narrowing'
import type { StructuredMailAuthority } from '../structured-mail/structured-mail-custody'
import type { StructuredMailboxParking } from '../structured-mail/structured-mailbox-parking'
import type { StructuredMailSettledState } from '../structured-mail/structured-mail-settled-state'

export type StructuredMailboxOwedArgs = [
  sessionId: string,
  from: AgentMessageSource,
  db: OrchestrationDb | null,
  claimedDeliveryId?: string
]

export function structuredMailboxOwedNow<TWaiter extends OrchestrationMessageWaiter>(
  authority: StructuredMailAuthority,
  host: StructuredPointerDeliveryDependencies<TWaiter>['host'],
  ...[sessionId, from, db, claimedDeliveryId]: StructuredMailboxOwedArgs
): QueuedMessageOwed {
  const owed = authority.owedNow(sessionId, from, db, claimedDeliveryId)
  const ids = orchestrationMailNotice(from)?.messages.map(({ messageId }) => messageId) ?? []
  return ownerAdjustedOwed(owed, host, sessionId, ids, db)
}

export function withdrawStaleStructuredMailbox(input: {
  mailboxes?: Iterable<string>
  getMailboxes: () => Iterable<string>
  invalidate: (mailboxHandle: string) => void
  endBurst: (mailboxHandle: string) => void
  deliver: (mailboxHandle: string) => void
}): void {
  try {
    for (const handle of input.mailboxes ?? input.getMailboxes()) {
      input.invalidate(handle)
      input.endBurst(handle)
      input.deliver(handle)
    }
  } catch {
    // A database closing under shutdown has no cards left to settle.
  }
}

export function redriveParkedStructuredMail(
  input: {
    parking: Pick<StructuredMailboxParking, 'parkedFor'>
    invalidate: (mailboxHandle: string) => void
    deliver: (
      mailboxHandle: string,
      reservedTypes: ReadonlySet<string> | undefined,
      runningAgentOnly: boolean
    ) => void
  },
  sessionId: string
): void {
  for (const [mailboxHandle, parked] of input.parking.parkedFor(sessionId)) {
    input.invalidate(mailboxHandle)
    input.deliver(mailboxHandle, parked.reservedTypes, parked.runningAgentOnly)
  }
}

export function forgetStructuredMailboxSession(
  input: {
    parking: Pick<StructuredMailboxParking, 'forget'>
    settledState: Pick<StructuredMailSettledState, 'forgetSession'>
    getMailboxes: (sessionId: string) => string[]
    withdraw: (mailboxes: string[]) => void
  },
  sessionId: string
): void {
  input.parking.forget(sessionId)
  input.settledState.forgetSession(sessionId)
  try {
    input.withdraw(input.getMailboxes(sessionId))
  } catch {
    // A database closing under shutdown has no cards left to settle.
  }
}

export function receivingStructuredMailbox<TWaiter extends OrchestrationMessageWaiter>(
  deps: StructuredPointerDeliveryDependencies<TWaiter>,
  mailboxHandle: string
): string | null {
  const id = deps.resolveStructuredTarget(mailboxHandle)?.sessionId
  return id && deps.host.currentFence(id) !== null && !deps.host.mailHeld?.(id) ? id : null
}

export function structuredMailboxStatusChanged<TWaiter extends OrchestrationMessageWaiter>(
  deps: StructuredPointerDeliveryDependencies<TWaiter>,
  settledState: StructuredMailSettledState,
  sessionId: string,
  status: string | null
): boolean {
  return settledState.statusChanged(sessionId, status, deps.host.currentFence(sessionId))
}

export function createStructuredMailboxIdleOnce<TWaiter extends OrchestrationMessageWaiter>(
  host: StructuredPointerDeliveryDependencies<TWaiter>['host']
): (sessionId: string) => Promise<boolean> {
  const idle = new Map<string, Promise<boolean>>()
  return (sessionId) => {
    const read =
      idle.get(sessionId) ??
      (async () =>
        !host.mailHeld?.(sessionId) && (await host.idle?.(sessionId).catch(() => false)) === true)()
    idle.set(sessionId, read)
    return read
  }
}
