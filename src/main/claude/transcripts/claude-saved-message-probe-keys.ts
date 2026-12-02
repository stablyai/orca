import { isClaudeToolResultContent } from '../../../shared/agent-hook-listener/providers/claude/transcripts/claude-tool-content'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { extractString } from '../../../shared/text/trimmed-string'
import { claudeSourceBlockId } from '../structured/journal/claude-streamed-block-identity'
import { claudeRecord, claudeText } from '../structured/journal/claude-structured-item-translation'

/** Emit only root Claude message identity keys SQL can match, without reading or decoding payloads. */
export function visitSavedClaudeMessageProbeKeys(
  row: Record<string, unknown>,
  providerSessionId: string,
  streamedBlockIndex: number | undefined,
  emit: (key: string, streamed: boolean) => boolean
): void {
  if (row.type === 'assistant') {
    if (claudeText(row.sessionId) !== providerSessionId) {
      return
    }
    const uuid = claudeText(row.uuid)
    const message = claudeRecord(row.message)
    if (!uuid || message?.role !== 'assistant') {
      return
    }
    const messageId = claudeText(message.id)
    if (
      messageId &&
      streamedBlockIndex !== undefined &&
      !emit(
        agentJournalItemKey({
          provider: 'claude',
          sessionId: providerSessionId,
          uuid: claudeSourceBlockId(messageId, streamedBlockIndex)
        }),
        true
      )
    ) {
      return
    }
    const hasThinking =
      Array.isArray(message.content) &&
      message.content.some((part) => claudeRecord(part)?.type === 'thinking')
    if (!hasThinking) {
      emit(agentJournalItemKey({ provider: 'claude', sessionId: providerSessionId, uuid }), false)
    }
    return
  }
  if (row.type === 'user') {
    const uuid = claudeText(row.uuid)
    const message = claudeRecord(row.message)
    if (!claudeText(row.sessionId) || !uuid || message?.role !== 'user') {
      return
    }
    const content = message.content
    const hasPromptContent =
      (typeof content === 'string' && content.length > 0) ||
      (Array.isArray(content) && content.some((part) => !isClaudeToolResultContent(part)))
    if (!hasPromptContent) {
      return
    }
    const keyUuid = extractString(uuid) ?? `${providerSessionId}:${uuid}`
    emit(
      agentJournalItemKey({ provider: 'claude', sessionId: providerSessionId, uuid: keyUuid }),
      false
    )
    return
  }
  if (row.type === 'attachment') {
    const attachment = claudeRecord(row.attachment)
    if (attachment?.type !== 'queued_command' || attachment.commandMode !== 'prompt') {
      return
    }
    const originKind = claudeRecord(attachment.origin)?.kind
    if (originKind !== undefined && originKind !== 'human') {
      return
    }
    if (typeof attachment.prompt !== 'string' && !Array.isArray(attachment.prompt)) {
      return
    }
    const keyUuid =
      claudeText(attachment.source_uuid) ??
      extractString(row.uuid) ??
      `${providerSessionId}:${String(row.uuid)}`
    emit(
      agentJournalItemKey({ provider: 'claude', sessionId: providerSessionId, uuid: keyUuid }),
      false
    )
    return
  }
  if (
    row.type === 'system' &&
    row.subtype === 'local_command' &&
    claudeRecord(row.commandRun)?.command === 'recap'
  ) {
    const uuid = claudeText(row.uuid)
    if (claudeText(row.sessionId) === providerSessionId && uuid) {
      emit(agentJournalItemKey({ provider: 'claude', sessionId: providerSessionId, uuid }), false)
    }
  }
}
