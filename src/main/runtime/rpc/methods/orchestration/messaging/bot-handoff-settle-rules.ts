/** What a bot turn end may settle beyond the requests that turn carried: handoffs skipped earlier
 *  by another running worker, and chain children whose parent request already has an outcome. */

type OutcomeLookup = {
  getBotRequestOutcome(messageId: string): string | null
}

type OpenHandoffLookup = OutcomeLookup & {
  listOpenBotHandoffs(botId: string): {
    request: { message_id: string }
    message: { read: number; to_handle: string }
  }[]
}

/** Read open handoffs to a bot that its ended turn may have skipped while a worker was still
 *  running. A later turn carries none of them, so the turn end re-checks them here. */
export function skippedOpenHandoffIds(
  db: OpenHandoffLookup,
  botId: string,
  recipientHandles: readonly string[]
): string[] {
  return db.listOpenBotHandoffs(botId).flatMap(({ request, message }) =>
    message.read === 1 && recipientHandles.includes(message.to_handle) ? [request.message_id] : []
  )
}

/** Whether a chain child can settle now. Each guard mirrors the turn-end path: the recipient's
 *  own turn must have ended, its workers must be idle, no child request may still hold it open,
 *  and no deliverable follow-up mail may be waiting to wake the recipient again. */
export function handoffCanSettle(facts: {
  read: boolean
  recipientTurnOpen: boolean
  hasActiveWorker: boolean
  hasOpenChild: boolean
  hasDeliverableFollowUp: boolean
}): boolean {
  return (
    facts.read &&
    !facts.recipientTurnOpen &&
    !facts.hasActiveWorker &&
    !facts.hasOpenChild &&
    !facts.hasDeliverableFollowUp
  )
}

/** A chain child waits while its parent request has no outcome; once the parent ends, the sender
 *  no longer needs the child held open on its behalf. */
export function chainChildWaitsForParent(
  db: OutcomeLookup,
  record: { answersRequest?: string; group?: unknown } | null
): boolean {
  return (
    record?.answersRequest !== undefined &&
    record.group === undefined &&
    db.getBotRequestOutcome(record.answersRequest) === null
  )
}
