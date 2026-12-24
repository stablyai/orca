// Run against the Orca profile on the Mac that owns the NCA sessions.
import { DatabaseSync } from 'node:sqlite'
import { isAbsolute, join } from 'node:path'
import { isPersistedAgentSessionRecord } from '../../../../src/shared/agent-session/lifecycle/agent-session-record'
import { decodePersistedAgentSessionRecord } from '../../../../src/shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import {
  ncaProjectRequest,
  type NcaConversation
} from '../../../../src/main/nca/nca-desktop-projects'
import {
  ncaConversation,
  updateNcaVisibility
} from '../../../../src/main/nca/nca-project-visibility'

function collect(root: string) {
  const db = new DatabaseSync(join(root, 'agent-session-domain.db'), { readOnly: true })
  const out: NcaConversation[] = []
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1500')
    const rows = db.prepare(
      "SELECT record_json FROM agent_session_records WHERE json_extract(record_json,'$.provider')='nca' ORDER BY rowid DESC"
    )
    for (const r of rows.iterate()) {
      if (typeof r.record_json !== 'string') {
        continue
      }
      const data: unknown = JSON.parse(r.record_json)
      if (!isPersistedAgentSessionRecord(data)) {
        continue
      }
      const row = ncaConversation(decodePersistedAgentSessionRecord(data).record)
      if (row) {
        out.push(row)
      }
    }
    return out
  } finally {
    db.close()
  }
}

async function main() {
  const [cmd = '--preview', root] = process.argv.slice(2)
  const action = cmd.startsWith('--') ? cmd.slice(2) : ''
  if (
    (action !== 'preview' && action !== 'enable' && action !== 'disable' && action !== 'once') ||
    !root ||
    !isAbsolute(root) ||
    process.argv.length > 4 ||
    process.platform !== 'darwin'
  ) {
    throw new Error(
      'Use --preview, --once, --enable or --disable followed by an absolute Orca profile directory on macOS'
    )
  }
  const conversations = action === 'disable' ? [] : collect(root)
  const request = ncaProjectRequest(AbortSignal.timeout(90_000))
  const result = await updateNcaVisibility(root, conversations, request, action)
  console.log(
    JSON.stringify({
      action,
      conversations: conversations.length,
      added: result?.added.length,
      existing: result?.existing.length,
      checked: result?.checked.length,
      missing: result?.missing.length,
      unverified: result?.unverified
    })
  )
}
void main().catch((error: unknown) => {
  console.error(
    'Orca NCA project sync did not finish.',
    error instanceof Error &&
      /^(NCA |Invalid NCA |Incomplete NCA |Duplicate NCA |Use --)/.test(error.message)
      ? error.message
      : error instanceof Error
        ? error.name
        : 'Error'
  )
  process.exitCode = 1
})
