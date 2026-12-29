// What the owner's Resource Manager reads of a teammate's chats and terminals, from the runtime that
// knows whose they are. Installed once per runtime; the collector reads it without the chat graph.
import type { Bot } from '#shared/bot-types'
import type { TerminalRecordsPart } from '../../runtime/terminal/records/terminal-records-part'
import { setTeammateResourceReader } from '../../memory/teammate-resource-usage'
import type { BotConversationActsForSources } from '../access/bot-conversation-acts-for'
import { chatTeammateOf } from './chat-tab-person'

type TeammateResourceRuntime = BotConversationActsForSources & {
  parts: { records: Pick<TerminalRecordsPart, 'ptyRecordOf'> }
}

export function installTeammateResourceReader(
  runtime: TeammateResourceRuntime,
  bots: () => readonly Bot[]
): void {
  setTeammateResourceReader({
    chatTeammate: (sessionId, worktreeId) => chatTeammateOf(runtime, bots(), sessionId, worktreeId),
    terminalLabel: (ptyId) => {
      const pty = runtime.parts.records.ptyRecordOf(ptyId)
      return pty?.manualTitle?.trim() || pty?.title?.trim() || null
    }
  })
}
