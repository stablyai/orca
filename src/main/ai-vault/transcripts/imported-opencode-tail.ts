import { createHash } from 'node:crypto'
import type { AgentJournalItemBody } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { stableJson } from '../../../shared/workspace-layout/persistence/workspace-layout-load-report'

/** Compare the retained suffix newest first, the order SQLite pages can stream it. */
export function importedOpenCodeTail() {
  const hash = createHash('sha256')
  let count = 0
  return {
    add(recordId: string, body: AgentJournalItemBody) {
      hash.update(stableJson([recordId, body])).update('\n')
      count++
    },
    finish() {
      return { count, digest: hash.digest('hex') }
    }
  }
}
