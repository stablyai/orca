import type { JournalReadmittedId } from './journal-input-reads'
import type { JournalSqlScope } from './journal-sql-scope'

const FAMILY = `SELECT message_id FROM journal_submission_attempts
  INDEXED BY journal_submission_family
  WHERE session_id=? AND epoch=? AND admission_family_id=? AND current=1`

export function firstLinkedAdmissionId(
  scope: JournalSqlScope,
  messageId: string,
  excluding: string
): string | undefined {
  const direct = scope.db
    .prepare(`SELECT message_id FROM journal_submission_attempts
      WHERE session_id=? AND epoch=? AND message_id=? AND current=1`)
    .get(...scope.prefix, messageId)
  const first =
    direct ??
    scope.db
      .prepare(
        `${FAMILY} AND message_id<>? ORDER BY attempt_sequence,attempt_index,ordinal LIMIT 1`
      )
      .get(...scope.prefix, messageId, excluding)
  return first ? String(scope.examined(first).message_id) : undefined
}

/** Both ends of a retained admission family, without reading a submission or its body. */
export function readJournalDomainReadmittedIds(
  scope: JournalSqlScope,
  clientMessageIds: readonly string[]
): JournalReadmittedId[] {
  const admissions: JournalReadmittedId[] = []
  const point = scope.db.prepare(`SELECT admission_family_id FROM journal_submission_attempts
    WHERE session_id=? AND epoch=? AND message_id=? AND current=1`)
  const latest = scope.db.prepare(
    `${FAMILY} ORDER BY attempt_sequence DESC,attempt_index DESC,ordinal DESC LIMIT 1`
  )
  for (const clientMessageId of clientMessageIds) {
    const source = point.get(...scope.prefix, clientMessageId)
    if (!source) {
      continue
    }
    const family = scope.examined(source).admission_family_id
    const familyId = typeof family === 'string' ? family : clientMessageId
    const head = latest.get(...scope.prefix, familyId)
    if (!head) {
      continue
    }
    const latestAdmittedAs = String(scope.examined(head).message_id)
    const firstAdmittedAs =
      typeof family === 'string'
        ? (firstLinkedAdmissionId(scope, familyId, '') ?? clientMessageId)
        : clientMessageId
    if (latestAdmittedAs !== clientMessageId || firstAdmittedAs !== clientMessageId) {
      admissions.push({ clientMessageId, firstAdmittedAs, latestAdmittedAs })
    }
  }
  return admissions
}
