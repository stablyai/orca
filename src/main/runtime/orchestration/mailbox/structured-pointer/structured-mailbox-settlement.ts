import type { OrchestrationDb } from '../../db/orchestration-db'
import { ownerAdjustedOwed } from '../../structured-mail-owner-narrowing'
import type { StructuredMailAuthority } from '../structured-mail/structured-mail-custody'
import type { StructuredMailOverdue } from '../structured-mail/structured-mail-overdue'
import type { StructuredMailSettledState } from '../structured-mail/structured-mail-settled-state'
import type { StructuredMailboxParking } from '../structured-mail/structured-mailbox-parking'
import type { StructuredMailBurstWait } from '../structured-mail/structured-mail-coalesce'
import { settleStructuredMailSends } from '../structured-mail/structured-mail-settlement'
import type { OrchestrationMessageWaiter } from '../terminal-pointer/mailbox-pointer-eligibility'
import type { StructuredPointerDeliveryDependencies } from './structured-mailbox-pointer-host-contract'
import {
  orchestrationMailNotice,
  type AgentMessageSource
} from '../../../../../shared/agent-session/journal/agent-session-message-source'

export function mailboxSettledStateActions(
  getDb: () => OrchestrationDb | null,
  parking: StructuredMailboxParking,
  burst: StructuredMailBurstWait,
  settled: StructuredMailSettledState,
  retry: (mailboxHandle: string) => void
) {
  const withdrawStale = (mailboxes?: Iterable<string>): void => {
    try {
      for (const handle of mailboxes ?? getDb()?.getStructuredMailSendMailboxes() ?? []) {
        settled.invalidate(handle)
        burst.rewind(handle)
        retry(handle)
      }
    } catch {
      // A database closing under shutdown has no cards left to settle.
    }
  }
  const forgetSession = (sessionId: string): void => {
    for (const [mailboxHandle] of parking.parkedFor(sessionId)) {
      burst.end(mailboxHandle)
    }
    parking.forget(sessionId)
    settled.forgetSession(sessionId)
    try {
      withdrawStale(getDb()?.getStructuredMailSendMailboxesForSession(sessionId) ?? [])
    } catch {
      // A database closing under shutdown has no cards left to settle.
    }
  }
  return { withdrawStale, forgetSession }
}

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
) {
  const owed = authority.owedNow(sessionId, from, db, claimedDeliveryId)
  const ids = orchestrationMailNotice(from)?.messages.map(({ messageId }) => messageId) ?? []
  return ownerAdjustedOwed(owed, host, sessionId, ids, db)
}

export function settleStructuredMailbox<TWaiter extends OrchestrationMessageWaiter>({
  db,
  mailboxHandle,
  deps,
  authority,
  settled,
  overdue
}: {
  db: OrchestrationDb
  mailboxHandle: string
  deps: StructuredPointerDeliveryDependencies<TWaiter>
  authority: StructuredMailAuthority
  settled: StructuredMailSettledState
  overdue: StructuredMailOverdue
}) {
  const owner = deps.resolveStructuredTarget(mailboxHandle)?.sessionId ?? null
  // Earlier sends still reserve their rows, so selection can skip them until something moves.
  if (!settled.needsSettling(mailboxHandle, owner) && !authority.ended(mailboxHandle)) {
    return null
  }
  const idle = new Map<string, Promise<boolean>>()
  const idleOnce = (sessionId: string) => {
    const read =
      idle.get(sessionId) ??
      (async () =>
        !deps.host.mailHeld?.(sessionId) &&
        (await deps.host.idle?.(sessionId).catch(() => false)) === true)()
    idle.set(sessionId, read)
    return read
  }
  return settled.settle(mailboxHandle, owner, () =>
    settleStructuredMailSends({
      db,
      mailboxHandle,
      host: deps.host,
      cliCommand: deps.getCliCommand(),
      repoint: (row) => authority.repointOnce(row),
      overdue: {
        check: async (row, epoch) => overdue.overdue(row, epoch, await idleOnce(row.session_id)),
        waiting: (rows) => overdue.keepOnly(mailboxHandle, rows)
      },
      owed: (sid, ids) =>
        ownerAdjustedOwed(authority.owedTo(sid, mailboxHandle, ids), deps.host, sid, ids, db)
    })
  )
}
