import { asRecord } from '../../../ai-vault/parsing/session-record-fields'

export type ClaudeSelectionRequest = {
  sessionId: string
  hostTools: readonly string[]
}

export type ClaudeSelectedMessage = {
  uuid: string
  queued?: true
  normalized?: Record<string, unknown>
}

process.once('message', (request: ClaudeSelectionRequest) => {
  void select(request).then(
    (selection) => process.send?.(selection, () => process.disconnect?.()),
    () => process.disconnect?.()
  )
})

async function select({ sessionId, hostTools }: ClaudeSelectionRequest) {
  const { getSessionMessages } = await import('@anthropic-ai/claude-agent-sdk')
  // With CLAUDE_CODE_DISABLE_PRECOMPACT_SKIP=1, Node reports ERR_FS_FILE_TOO_LARGE at 2 GiB or more.
  const messages = await getSessionMessages(sessionId, { includeSystemMessages: true })
  const tools = new Set(hostTools)
  return messages.map((row): ClaudeSelectedMessage => {
    const flags = asRecord(row)
    const voice = asRecord(flags?.origin)?.kind === 'voice-call'
    if (tools.has(row.uuid) || voice || flags?.isQueuedCommand === true) {
      return {
        uuid: row.uuid,
        ...(flags?.isQueuedCommand === true ? { queued: true as const } : {}),
        normalized: {
          type: row.type,
          message: row.message,
          ...(flags?.timestamp === undefined ? {} : { timestamp: flags.timestamp }),
          ...(flags?.origin === undefined ? {} : { origin: flags.origin })
        }
      }
    }
    return { uuid: row.uuid }
  })
}
