/** Rules for re-checking handoffs a bot turn end may settle beyond the requests that turn carried. */

type OutcomeLookup = {
  getBotRequestOutcome(messageId: string): string | null
}

type OpenHandoffLookup = OutcomeLookup & {
  listSkippedOpenHandoffs(botId: string): {
    request: { message_id: string }
    message: { read: number; to_handle: string }
  }[]
}

type ChainChildLookup = {
  listEndedChainChildren(fromBotId: string): { request: { message_id: string } }[]
}

/** Read open handoffs addressed to this chat's mailboxes that an earlier turn skipped because another
 *  worker was still running. A later turn carries none of them, so its end re-checks them once. */
export function skippedOpenHandoffIds(
  db: OpenHandoffLookup,
  botId: string,
  mailboxes: readonly string[]
): string[] {
  return db
    .listSkippedOpenHandoffs(botId)
    .flatMap(({ request, message }) =>
      message.read === 1 && mailboxes.includes(message.to_handle) ? [request.message_id] : []
    )
}

/** Chain children whose parent request already ended and whose recipient chat is not working.
 *  Nothing else looks at them again, so the sender's next clean turn end settles them. */
export function endedParentChainChildIds(db: ChainChildLookup, botId: string): string[] {
  return db.listEndedChainChildren(botId).map(({ request }) => request.message_id)
}

/** A chain child stays open while its parent request has no outcome so its sender keeps waiting;
 *  once the parent ends, nothing looks at the child again, so it settles on its own turn end. */
export function chainChildWaitsForParent(
  db: OutcomeLookup,
  record: { answersRequest?: string; group?: unknown } | null
): boolean {
  return (
    record?.answersRequest !== undefined &&
    !record.group &&
    db.getBotRequestOutcome(record.answersRequest) === null
  )
}
