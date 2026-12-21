import { createHash } from 'node:crypto'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { journalLifecycleItemMutation } from '../../native-chat/agent-session-journal/writing/journal-lifecycle-mutation'
import {
  continuedOutsideNotice,
  continuedOutsideRecordId,
  HISTORY_CATCH_UP_MAX_OPERATIONS,
  type HistoryCatchUpBatchEntry,
  type HistoryCatchUpPlan
} from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import { createHistoryCatchUpBatches } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up-batches'
import type { ClaudeTranscriptItemReader } from './claude-transcript-item-reader'
import { agentSessionHostStatusBody } from '../../../shared/agent-session/view/agent-session-host-status-rows'
import { isAgentSessionCompactionRow } from '../../../shared/agent-session/conversation-context/agent-session-compaction'

/** Turns an imported transcript's rows into catch-up commits, with the "continued outside" divider. */
export async function claudeTranscriptImportBatches(input: {
  rows: ReturnType<typeof journalLifecycleItemMutation>[]
  saved: ClaudeTranscriptItemReader['saved']
  dependencies: ClaudeTranscriptItemReader['dependencies']
  /** Whether the divider reads as rewound; null when the chat holds nothing for one to follow. */
  rewound: boolean | null
  partial?: true
  sessionId: string
  epoch: string
  savedLeaf?: string
  providerSessionId: string
  uuids: string[]
  check: () => void
}): Promise<HistoryCatchUpPlan[] | null> {
  const { rows, saved, dependencies } = input
  // A row that renders nothing adds no divider either; a compaction row alone is not outside work.
  const revised = new Set(
    rows.flatMap((row) => {
      const key = agentJournalItemKey(row.identity)
      return row.kind === 'item' && saved(key) ? [key] : []
    })
  )
  // Every commit checks the items the rows depend on that none of them rewrites.
  const batch = createHistoryCatchUpBatches((first) => {
    for (const [key, item] of dependencies) {
      if (!revised.has(key)) {
        first.expectItem(key, { canonicalItemId: item.itemId, revision: item.revision })
      }
    }
  })
  const hasPriorSavedHistory = [...dependencies.values()].some(
    (item) => item.body.kind !== 'turn' && !isAgentSessionCompactionRow(item.body)
  )
  const firstCreated = rows.find(
    (row) =>
      row.kind === 'item' &&
      row.body.kind !== 'turn' &&
      !isAgentSessionCompactionRow(row.body) &&
      !dependencies.has(agentJournalItemKey(row.identity))
  )
  let split = false
  let group: HistoryCatchUpBatchEntry[] = []
  if (input.rewound !== null && firstCreated && !hasPriorSavedHistory) {
    group.push({
      mutation: journalLifecycleItemMutation(
        { turnScope: AGENT_JOURNAL_THREAD_SCOPE },
        {
          provider: 'legacy',
          agent: 'claude',
          sessionId: input.sessionId,
          recordId: continuedOutsideRecordId(agentJournalItemKey(firstCreated.identity))
        },
        input.partial
          ? agentSessionHostStatusBody(
              input.rewound ? 'continued-outside-rewound-partial' : 'continued-outside-partial'
            )
          : continuedOutsideNotice(input.rewound)
      )
    })
  }
  // Keep a prompt and its output in one commit so an interruption cannot strand half a turn.
  const flush = async () => {
    const before = batch.size
    if (group.length <= HISTORY_CATCH_UP_MAX_OPERATIONS) {
      try {
        batch.pushGroup(group)
        group = []
      } catch (error) {
        if (!(error instanceof Error && error.message === 'too-large') || batch.size !== before) {
          throw error
        }
      }
    }
    // A single turn larger than an empty commit still needs the original per-item path.
    split ||= group.length > 0
    for (const entry of group) {
      batch.pushGroup([entry])
      await batch.pause()
    }
    group = []
    await batch.pause()
  }
  for (const row of rows) {
    if (
      row !== rows[0] &&
      row.body.kind === 'message' &&
      row.body.role === 'user' &&
      row.turnScope.kind === 'thread'
    ) {
      await flush()
    }
    const existing = saved(agentJournalItemKey(row.identity))
    group.push({
      mutation: row,
      ...(existing
        ? { expected: { canonicalItemId: existing.itemId, revision: existing.revision } }
        : {})
    })
  }
  await flush()
  input.check()
  const plans = await batch.finish('claude-history-import', [
    input.epoch,
    input.providerSessionId,
    input.uuids
  ])
  const last = plans.at(-1)
  if (input.savedLeaf && last) {
    const key = createHash('sha256')
      .update(JSON.stringify([input.providerSessionId, input.savedLeaf]))
      .digest('hex')
    if (input.partial) {
      if (split && plans.length > 1) {
        throw new Error('too-large')
      }
      for (const plan of plans) {
        plan.continuity = { key, action: 'window' }
      }
    } else {
      if (split && plans.length > 1) {
        plans[0].continuity = { key, action: 'begin' }
      }
      last.continuity = { key, action: 'finish' }
    }
  }
  return plans
}
