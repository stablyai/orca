import { agentJournalItemSubagentId } from '#shared/agent-session/journal/agent-session-journal-producer'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { isNativeChatProviderRetryRow } from '#shared/native-chat/transcript/notices/native-chat-provider-retry-runs'
import { desktopStructuredTranscript } from '@/runtime/native-chat/session-read/structured-agent-session-message-projection'

export type GroupReconnect = {
  rows: NativeChatMessage[]
  progress: string
  https: boolean
  active: boolean
}

function reconnectStep(message: NativeChatMessage): string | null {
  const block = message.blocks.length === 1 ? message.blocks[0] : undefined
  if (
    message.role !== 'system' ||
    block?.type !== 'text' ||
    block.tone !== 'warning' ||
    block.presentation ||
    block.contextClear ||
    block.orcaStop ||
    block.providerFrame?.provider !== 'codex'
  ) {
    return null
  }
  if (block.providerFrame.kind === 'notification:error' && isNativeChatProviderRetryRow(message)) {
    const detail = block.failure?.detail
    const match =
      detail?.audience === 'person' &&
      /^Reconnecting\.\.\. ([1-9]\d*)\/([1-9]\d*)\.?$/.exec(detail.text)
    return match && Number.isSafeInteger(Number(match[2])) && Number(match[1]) <= Number(match[2])
      ? `${match[1]}/${match[2]}`
      : null
  }
  if (
    !block.failure &&
    block.providerFrame.kind === 'notification:warning' &&
    /^Falling back from WebSockets to HTTPS transport\.(?:[ \n]request timed out\.?)?$/.test(
      block.text
    )
  ) {
    return 'https'
  }
  return null
}

// A group turn has no separate live retry line. Keep the first key and all original diagnostics.
export function projectBotGroupTranscript(items: readonly AgentJournalRenderItem[], agent: string) {
  const transcript = desktopStructuredTranscript.transcript(items)
  if (agent !== 'codex' || !transcript.messages.some(isNativeChatProviderRetryRow)) {
    return { ...transcript, reconnects: undefined }
  }

  const scopes = new Map(items.map((item) => [item.itemId, item.turnScope]))
  const messages: NativeChatMessage[] = []
  const reconnects = new Map<string, GroupReconnect>()
  let current: GroupReconnect | undefined
  for (const message of transcript.messages) {
    const step = reconnectStep(message)
    const first = current?.rows[0]
    const scope = scopes.get(message.id)
    const start = first && scopes.get(first.id)
    if (
      current &&
      first &&
      (step === null ||
        agentJournalItemSubagentId(first) !== agentJournalItemSubagentId(message) ||
        first.attempt !== message.attempt ||
        start?.kind !== scope?.kind ||
        (start?.kind === 'turn' && scope?.kind === 'turn' && start.turnItemId !== scope.turnItemId))
    ) {
      current.active = false
      current = undefined
    }
    if (step === null || (step === 'https' && !current)) {
      messages.push(message)
      continue
    }
    if (!current) {
      current = { rows: [], progress: step, https: false, active: true }
      reconnects.set(message.id, current)
      messages.push(message)
    }
    current.rows.push(message)
    if (step === 'https') {
      current.https = true
    } else {
      current.progress = step
    }
  }
  return { ...transcript, messages, reconnects }
}
