// The dialog's journal fallback: when the detail read has no exact command (providers without a
// structured session store), the background-task block's parent tool call supplies the command
// for display only — Copy stays a credit of the exact-command read.

import type { AgentJournalRenderItem } from '../../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { NativeChatBackgroundTaskBlock } from '../../../../../../../shared/native-chat/native-chat-types'

/** Only a shell launch donates its command: other tools' inputs are not commands. */
const SHELL_TOOL_NAMES = new Set([
  'Bash',
  'bash',
  'Shell',
  'shell',
  'local_shell',
  'exec',
  'terminal'
])

function commandFromToolInput(input: unknown): string | null {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: provider tool inputs are untyped JSON; only the shell command field is read
  const command = (input as Record<string, unknown>).command
  return typeof command === 'string' && command.trim().length > 0 ? command : null
}

/** The command of the tool call a background task was launched by, read from journal rows.
 *  Claude transcripts keep the launching shell call with its `input.command`; the task block
 *  links to it through `parentToolUseId`, matching the call's `callId`. */
export function backgroundTaskCommandFromJournal(
  block: NativeChatBackgroundTaskBlock,
  items: readonly AgentJournalRenderItem[]
): string | null {
  const parentId = block.parentToolUseId
  if (parentId === undefined) {
    return null
  }
  for (const item of items) {
    if (item.body.kind !== 'tool-call' || item.body.callId !== parentId) {
      continue
    }
    if (!SHELL_TOOL_NAMES.has(item.body.name)) {
      return null
    }
    return commandFromToolInput(item.body.input)
  }
  return null
}
