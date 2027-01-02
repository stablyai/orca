import { createHash } from 'node:crypto'
import type { AgentJournalItemBody } from '#shared/agent-session/journal/agent-session-journal-types'
import { canonicalJson } from '#shared/json/canonical-json'

/** Compare the retained suffix newest first, the order SQLite pages can stream it. */
export function importedOpenCodeTail() {
  const hash = createHash('sha256')
  let count = 0
  return {
    add(recordId: string, body: AgentJournalItemBody) {
      hash.update(canonicalJson([recordId, body])).update('\n')
      count++
    },
    finish() {
      return { count, digest: hash.digest('hex') }
    }
  }
}
