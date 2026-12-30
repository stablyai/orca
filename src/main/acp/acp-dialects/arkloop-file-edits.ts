// ArkLoop's file tools take Claude's arguments under lowercase names.

import type { AgentJournalToolCallItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { editFilesFromToolPair } from '#shared/native-chat/tools/native-chat-edit-normalize'
import { MAX_PRESERVED_EDIT_INPUT_BYTES } from '../../native-chat/agent-session-wire/publication/history/agent-session-bounded-frame-item'
import { jsonBytes } from '../../native-chat/agent-session-wire/publication/history/json-string-shortening'
import type { ToolCallUpdate } from '../generated/acp-protocol.generated'

const CLAUDE_NAMES: ReadonlyMap<string, string> = new Map([
  ['edit', 'Edit'],
  ['write', 'Write']
])

export function arkLoopFileToolName(update: ToolCallUpdate): string | undefined {
  return update.name == null ? undefined : CLAUDE_NAMES.get(update.name)
}

/** ArkLoop attaches the diff before running the edit, so skip duplicate diff rows when input is whole. */
export function arkLoopDiffRepeatsCall(call: AgentJournalToolCallItem, diffCount: number): boolean {
  if (jsonBytes(call.input) > MAX_PRESERVED_EDIT_INPUT_BYTES) {
    return false
  }
  const files = editFilesFromToolPair({ name: call.name, input: call.input, state: 'completed' })
  return files !== null && files.length >= diffCount
}
