// Removes saved drafts that agy discarded from turns the chat keeps.

import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { acpNamedTextKey } from '../../acp/timeline/acp-turn-messages'
import { createLegacyProviderTimelineIdentityScheme } from '../../native-chat/agent-session-timeline/provider-timeline-identity'
import type { HistoryCatchUpPlan } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import { createHistoryCatchUpBatches } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up-batches'
import { extractAntigravityMessageText } from './antigravity-transcript-prompt-digests'
import type { AntigravityReconcilePlanInput } from './antigravity-transcript-reconcile-plan'
import { assistantTextMatches } from './antigravity-transcript-turn-matching'

/** The rows one step can have: imported from the transcript, or streamed live as message `step-<N>`. */
function savedStepIdentities(sessionId: string, providerSessionId: string, recordId: string) {
  const agent = 'antigravity' as const
  const streamed = createLegacyProviderTimelineIdentityScheme({ agent, sessionId }).item({
    namespace: providerSessionId,
    key: {
      source: 'provider',
      value: acpNamedTextKey(recordId.replace(':', '-'), 'assistant')
    },
    family: 'item',
    thread: providerSessionId
  })
  return [{ provider: 'legacy' as const, agent, sessionId: providerSessionId, recordId }, streamed]
}

export async function planDiscardedAntigravitySteps(
  input: Pick<
    AntigravityReconcilePlanInput,
    | 'sessionId'
    | 'providerSessionId'
    | 'baseline'
    | 'transcriptTurns'
    | 'matchedPrefix'
    | 'history'
    | 'check'
  >
): Promise<HistoryCatchUpPlan[]> {
  const { sessionId, providerSessionId, baseline, history } = input
  const batches = createHistoryCatchUpBatches(() => {})
  for (let index = 0; index < input.matchedPrefix; index++) {
    const transcriptTurn = input.transcriptTurns[index]!
    const journalTurn = baseline.journalTurns[index]!
    const { discards } = transcriptTurn
    // A draft goes only when the saved turn also holds the reply that replaced it.
    if (!discards?.steps.length || !assistantTextMatches(journalTurn, transcriptTurn)) {
      continue
    }
    for (const step of discards.steps) {
      for (const identity of savedStepIdentities(sessionId, providerSessionId, step.recordId)) {
        const item = await history.reads.item(agentJournalItemKey(identity))
        input.check()
        if (
          item?.body.kind !== 'message' ||
          item.body.role !== 'assistant' ||
          (item.turnScope?.kind === 'turn' &&
            !journalTurn.turnItemIds.has(item.turnScope.turnItemId))
        ) {
          continue
        }
        // agy reuses step numbers after a rewind, so the words must match too.
        const { text } = extractAntigravityMessageText(item.body)
        if (text === step.fullText || text === step.boundedText) {
          batches.pushGroup([
            {
              mutation: { kind: 'tombstone', identity },
              expected: { canonicalItemId: item.itemId, revision: item.revision }
            }
          ])
        }
      }
    }
    await batches.pause()
  }
  const { epoch, sequence } = baseline.physicalCursor
  return batches.size > 0
    ? batches.finish('antigravity-transcript-discard', [epoch, sequence, providerSessionId])
    : []
}
