import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'

/** Withdraws still-waiting queued cards for a deleted automation inside the session lane so
 *  opening a resting session cannot drain them ahead of withdrawal. */
export function withdrawQueuedAutomationRunCards(
  context: Pick<
    StructuredAgentSessionMutationContext,
    'deps' | 'sessions' | 'openConversation' | 'serialize'
  >,
  sessionId: string,
  automationId: string,
  runMessageIds?: ReadonlySet<string>
): Promise<string[]> {
  const { store } = context.deps
  if (
    store.readOnly ||
    !store.getConversation(sessionId) ||
    store.isSessionUnreadable?.(sessionId)
  ) {
    return Promise.resolve([])
  }
  return context.serialize(sessionId, async () => {
    const existing = context.sessions.get(sessionId)
    if (existing && existing.journal.queuedMessages.waitingCount() === 0) {
      return []
    }
    const session = existing ?? (await context.openConversation(sessionId))
    if (!session || session.journal.queuedMessages.waitingCount() === 0) {
      return []
    }
    const cards = await session.journal.queuedMessages.list()
    const waiting = cards.filter(
      (card) =>
        card.state === 'waiting' &&
        card.consumedAs === null &&
        card.body.origin === 'automation-run' &&
        (card.body.automationRun?.automation.id === automationId ||
          (runMessageIds !== undefined && runMessageIds.has(card.messageId)))
    )
    if (waiting.length === 0) {
      return []
    }
    const withdrawn = await session.journal.queuedMessages.withdraw(
      waiting.map((card) => card.messageId)
    )
    return withdrawn.map((card) => card.messageId)
  })
}
