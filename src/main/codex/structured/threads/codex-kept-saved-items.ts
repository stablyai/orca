import { isDeepStrictEqual } from 'node:util'
import type { AgentJournalItemIdentity } from '#shared/agent-session/journal/agent-session-journal-identity'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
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
import { CodexTurnOrdinals } from '../journal/codex-turn-ordinals'

export type SavedCodexRows = Pick<StructuredAgentSessionHistoryJournal['reads'], 'itemBody'>

/** Asked of a turn's items in order: false when one finished but the chat has no finished row for it. */
export function savedCodexItemCheck(
  chat: {
    threadId: string
    savedRows?: SavedCodexRows
    savedHelpers?: ReadonlySet<string>
  },
  turnId: string
): (item: CodexThreadItem) => Promise<boolean> {
  const { threadId, savedRows: rows, savedHelpers } = chat
  const ordinals = new CodexTurnOrdinals()
  return async (item) => {
    const live = codexItemIdentity({ threadId, turnId, item, ordinals })
    if (readCodexSubagentActivity(item) !== null) {
      // Its card shows it, and only a helper with a card is sure to be rebuilt.
      return readCodexSubagentAnnouncements(item, threadId).every(
        ({ agentThreadId, spawned }) => !spawned || savedHelpers?.has(agentThreadId) === true
      )
    }
    const body = codexItemBody(item)
    if (
      // A person's messages show from their sends.
      item.type === 'userMessage' ||
      !body ||
      !codexBodyHasWords(body) ||
      // Still running: its end arrives live.
      item.status === 'inProgress' ||
      (body.kind === 'tool-call' && body.state === 'running')
    ) {
      return true
    }
    const compaction: AgentJournalItemIdentity = {
      provider: 'orca',
      clientMessageId: `codex-compaction:${codexCompactionKey(threadId, turnId)}`
    }
    const read = async (identity: AgentJournalItemIdentity) =>
      (await rows?.itemBody(agentJournalItemKey(identity))) ?? null
    const saved =
      item.type === 'contextCompaction'
        ? await read(compaction)
        : ((await read(live)) ??
          (await read(codexNonMessageIdentity(threadId, turnId, item.id, true))))
    // Cut while streaming, a reply or plan is saved without its end.
    if (saved?.kind === 'message' && body.kind === 'message') {
      return saved.state === 'completed' || isDeepStrictEqual(saved.blocks, body.blocks)
    }
    if (saved?.kind === 'status' && body.kind === 'status' && item.type === 'plan') {
      return saved.text === body.text
    }
    return saved !== null && !(saved.kind === 'tool-call' && saved.state === 'running')
  }
}
