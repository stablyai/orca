import type { AgentSessionProviderHandleChain } from '../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { readPiDialogueSourceProof } from '../../../../pi/rpc/history/rpc-dialogue-source-proof'
import type { SqlAgentSessionJournal } from '../../../agent-session-journal/journal-sql-store'
import { readAgentSessionHistory } from './agent-session-history-page'
import { captureVisibleDialogue } from './visible-dialogue-snapshot'

export function readPiDialogueSnapshot(
  id: string,
  journal: SqlAgentSessionJournal,
  chain: () => AgentSessionProviderHandleChain
) {
  return captureVisibleDialogue(id, {
    cursor: () => journal.reads.cursor(),
    sourceProof: (cursor) => readPiDialogueSourceProof(chain(), id, cursor),
    page: (before) =>
      readAgentSessionHistory(journal, {
        sessionId: id,
        direction: before ? 'before' : 'tail',
        cursor: before,
        limit: 100
      }),
    item: (itemId) => journal.reads.item(itemId)
  })
}
