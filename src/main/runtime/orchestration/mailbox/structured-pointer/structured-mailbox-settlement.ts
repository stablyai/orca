import type { OrchestrationDb } from '../../db/orchestration-db'
import { ownerAdjustedOwed } from '../../structured-mail-owner-narrowing'
import type { StructuredMailAuthority } from '../structured-mail/structured-mail-custody'
import type { StructuredMailOverdue } from '../structured-mail/structured-mail-overdue'
import type { StructuredMailSettledState } from '../structured-mail/structured-mail-settled-state'
import { settleStructuredMailSends } from '../structured-mail/structured-mail-settlement'
import type { OrchestrationMessageWaiter } from '../terminal-pointer/mailbox-pointer-eligibility'
import type { StructuredPointerDeliveryDependencies } from './structured-mailbox-pointer-host-contract'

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
