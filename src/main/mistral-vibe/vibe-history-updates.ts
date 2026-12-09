import type { SessionUpdate } from '../acp/generated/acp-protocol.generated'
import { vibeObject, vibeObjects, vibeString, type VibeObject } from './vibe-wire-values'

export function vibeEntryUpdates(entry: VibeObject, previous?: VibeObject): SessionUpdate[] {
  const id = vibeString(entry.id)
  if (entry.type === 'message' || entry.type === 'reasoning') {
    if (entry.role === 'system') {
      return []
    }
    const text =
      entry.type === 'reasoning'
        ? vibeString(entry.text)
        : vibeObjects(entry.content)
            .filter((block) => block.type === 'text')
            .map((block) => vibeString(block.text))
            .join('\n\n')
    const before = !previous
      ? ''
      : previous.type === 'reasoning'
        ? vibeString(previous.text)
        : vibeObjects(previous.content)
            .filter((block) => block.type === 'text')
            .map((block) => vibeString(block.text))
            .join('\n\n')
    if (text === before && entry.generationStatus === previous?.generationStatus) {
      return []
    }
    return [
      {
        sessionUpdate:
          entry.type === 'reasoning'
            ? 'agent_thought_chunk'
            : entry.role === 'user'
              ? 'user_message_chunk'
              : 'agent_message_chunk',
        messageId: id,
        content: { type: 'text', text },
        _meta: {
          vibeEntryId: id,
          vibeTurnId: entry.turnId,
          complete: entry.generationStatus === 'completed'
        }
      }
    ]
  }
  if (entry.type !== 'effect') {
    return []
  }
  const detail = vibeObject(entry.detail)
  const state = vibeObject(entry.state)
  const status =
    state.status === 'completed'
      ? 'completed'
      : ['failed', 'cancelled', 'skipped'].includes(String(state.status))
        ? 'failed'
        : state.status === 'pending'
          ? 'pending'
          : 'in_progress'
  const kind =
    detail.kind === 'shell'
      ? 'execute'
      : ['file_edit', 'file_write'].includes(String(detail.kind))
        ? 'edit'
        : detail.kind === 'file_read'
          ? 'read'
          : ['file_search', 'web_search'].includes(String(detail.kind))
            ? 'search'
            : 'other'
  const output =
    typeof state.outputText === 'string'
      ? state.outputText
      : state.error
        ? JSON.stringify(state.error)
        : ''
  const input = vibeObject(detail.input ?? {})
  const result = detail.kind === 'file_write' ? vibeObject(state.output ?? {}) : {}
  const path = typeof input.filePath === 'string' ? input.filePath : undefined
  const diffs =
    path &&
    detail.kind === 'file_edit' &&
    typeof input.oldString === 'string' &&
    typeof input.newString === 'string'
      ? [{ type: 'diff' as const, path, oldText: input.oldString, newText: input.newString }]
      : path &&
          detail.kind === 'file_write' &&
          typeof input.content === 'string' &&
          typeof result.previousContent === 'string'
        ? [{ type: 'diff' as const, path, oldText: result.previousContent, newText: input.content }]
        : []
  return [
    {
      sessionUpdate: previous ? 'tool_call_update' : 'tool_call',
      toolCallId: id,
      title: vibeString(entry.title),
      kind,
      status,
      rawInput: detail.input ?? detail,
      ...(state.output !== undefined ? { rawOutput: state.output } : {}),
      ...(path ? { locations: [{ path }] } : {}),
      content: [
        ...diffs,
        ...(output
          ? [{ type: 'content' as const, content: { type: 'text' as const, text: output } }]
          : [])
      ],
      _meta: { vibeEntryId: id, vibeTurnId: entry.turnId }
    }
  ]
}
