import { asRecord } from '../../../ai-vault/parsing/session-record-fields'
import type { JournalReplacementItem } from '../context-epochs/journal-epoch-replacement'
import { projectClaudeImport } from './journal-claude-import-projection'

export type ClaudeSelectionRequest = {
  sessionId: string
  snapshotPath: string
  hostTools: readonly string[]
}

export type ClaudeSelectedMessage = {
  uuid: string
  queued?: true
}

export type ClaudeSelectionReply =
  | { kind: 'selected'; messages: ClaudeSelectedMessage[] }
  | { kind: 'projected'; items: JournalReplacementItem[] }

process.once('message', (request: ClaudeSelectionRequest) => {
  void select(request).then(
    (items) => {
      const reply: ClaudeSelectionReply = { kind: 'projected', items }
      process.send?.(reply, () => process.disconnect?.())
    },
    () => process.disconnect?.()
  )
})

async function select({ sessionId, snapshotPath, hostTools }: ClaudeSelectionRequest) {
  const { getSessionMessages } = await import('@anthropic-ai/claude-agent-sdk')
  // With CLAUDE_CODE_DISABLE_PRECOMPACT_SKIP=1, Node reports ERR_FS_FILE_TOO_LARGE at 2 GiB or more.
  const messages = await getSessionMessages(sessionId, { includeSystemMessages: true })
  const tools = new Set(hostTools)
  const selected = messages.map((row): ClaudeSelectedMessage =>
    asRecord(row)?.isQueuedCommand === true ? { uuid: row.uuid, queued: true } : { uuid: row.uuid }
  )
  if (selected.length === 0) {
    return []
  }
  const positions = await new Promise<number[]>((resolve) => {
    process.once('message', resolve)
    const reply: ClaudeSelectionReply = { kind: 'selected', messages: selected }
    process.send?.(reply)
  })
  // Apply the journal's byte window before cloning any bodies across IPC.
  return projectClaudeImport(snapshotPath, sessionId, selected, positions, (rank) => {
    const row = messages[rank]!
    const flags = asRecord(row)
    const voice = asRecord(flags?.origin)?.kind === 'voice-call'
    if (tools.has(row.uuid) || voice || selected[rank]?.queued) {
      return {
        type: row.type,
        message: row.message,
        ...(flags?.timestamp === undefined ? {} : { timestamp: flags.timestamp }),
        ...(flags?.origin === undefined ? {} : { origin: flags.origin })
      }
    }
    return undefined
  })
}
