import { isDeepStrictEqual } from 'node:util'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalItemBody } from '#shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionHistoryJournal } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-journal-views'
import {
  readCodexSubagentActivity,
  readCodexSubagentAnnouncements
} from '../background-work/codex-subagent-activity'
import { codexItemBody } from '../items/codex-structured-item-translation'
import {
  codexItemIdentity,
  codexNonMessageIdentity,
  type CodexThreadItem
} from '../items/codex-thread-item-identity'
import { codexBodyHasWords } from '../items/codex-unfinished-item-body'
import { codexCompactionKey } from '../journal/codex-structured-journal-compactions'
import { codexTurnLifecycleIdentity } from '../journal/codex-structured-journal-translation-turns'
import { CodexTurnOrdinals } from '../journal/codex-turn-ordinals'

export type SavedCodexRows = {
  sessionId: string
  reads: Pick<StructuredAgentSessionHistoryJournal['reads'], 'historyItems'>
}

/** Asked of a turn's item pages in order: false when one finished but the chat has no finished row for it. */
export function savedCodexItemsCheck(
  chat: {
    threadId: string
    savedRows?: SavedCodexRows
    savedHelpers?: ReadonlySet<string>
    signal?: AbortSignal
  },
  turnId: string
): (items: readonly CodexThreadItem[]) => Promise<boolean> {
  const { threadId, savedRows, savedHelpers, signal } = chat
  const ordinals = new CodexTurnOrdinals()
  const compactionKey = agentJournalItemKey({
    provider: 'orca',
    clientMessageId: `codex-compaction:${codexCompactionKey(threadId, turnId)}`
  })
  return async (items) => {
    const finished: { item: CodexThreadItem; body: AgentJournalItemBody; keys: string[] }[] = []
    for (const item of items) {
      const live = codexItemIdentity({ threadId, turnId, item, ordinals })
      if (readCodexSubagentActivity(item) !== null) {
        // Its card shows it, and only a helper with a card is sure to be rebuilt.
        const carded = readCodexSubagentAnnouncements(item, threadId).every(
          ({ agentThreadId, spawned }) => !spawned || savedHelpers?.has(agentThreadId) === true
        )
        if (!carded) {
          return false
        }
        continue
      }
      // A command's output isn't compared, and hashing a large one would block the main process.
      const body = codexItemBody(
        item.type === 'commandExecution' ? { ...item, aggregatedOutput: null } : item
      )
      if (
        // A person's messages show from their sends.
        item.type === 'userMessage' ||
        !body ||
        !codexBodyHasWords(body) ||
        // Still running: its end arrives live.
        item.status === 'inProgress' ||
        (body.kind === 'tool-call' && body.state === 'running')
      ) {
        continue
      }
      const keys =
        item.type === 'contextCompaction'
          ? [compactionKey]
          : [live, codexNonMessageIdentity(threadId, turnId, item.id, true)].map(
              agentJournalItemKey
            )
      finished.push({ item, body, keys })
    }
    if (finished.length === 0) {
      return true
    }
    if (!savedRows) {
      return false
    }
    const read = await savedRows.reads.historyItems(
      finished.flatMap(({ keys }) => keys),
      { signal }
    )
    const rows = new Map(read.map(({ key, item }) => [key, item]))
    const turnItemId = agentJournalItemKey(codexTurnLifecycleIdentity(savedRows.sessionId, turnId))
    return finished.every(({ item, body, keys }) => {
      // A live tool key names no turn, and Codex can reuse a tool id in a later one.
      const liveToolKey = agentJournalItemKey(codexNonMessageIdentity(threadId, turnId, item.id))
      const saved = keys
        .map((key) => ({ key, row: rows.get(key) }))
        .find(
          ({ key, row }) =>
            row &&
            (key !== liveToolKey ||
              (row.turnScope?.kind === 'turn' && row.turnScope.turnItemId === turnItemId))
        )?.row?.body
      return saved !== undefined && savedWhole(saved, body)
    })
  }
}

/** An interrupted reply, plan or tool is saved as ended without its real end. */
function savedWhole(saved: AgentJournalItemBody, body: AgentJournalItemBody): boolean {
  if (saved.kind === 'message' && body.kind === 'message') {
    return isDeepStrictEqual(saved.blocks, body.blocks)
  }
  if (saved.kind === 'status' && body.kind === 'status' && body.presentation === 'plan-document') {
    return saved.text === body.text
  }
  if (saved.kind === 'tool-call') {
    return body.kind === 'tool-call' && saved.state === body.state && saved.endedAs === undefined
  }
  return true
}
