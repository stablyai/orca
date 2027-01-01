import { isKnownHarnessInjectedUserTurnText } from '#shared/agent-session/journal/harness-injected-user-turns'
import { claudeBashInputAsTypedCommand } from '#shared/agent-hook-listener/providers/claude/transcripts/claude-bash-input'
import { dropClaudeLeadingSystemReminders } from '#shared/agent-hook-listener/providers/claude/transcripts/claude-leading-system-reminder'
import { parseNativeChatCommandEnvelope } from '#shared/native-chat/transcript/messages/native-chat-command-envelope'
import {
  isEditorContextBlock,
  normalizeTitleText
} from '../../parsing/session-scanner-text-normalization'
import { decodeSessionMessage } from '../../transcripts/session-decoded-message'

// These envelopes wrap what a lead agent asked for; the rest of the harness markup names nothing.
const MESSAGE_ENVELOPE = /\s*<(teammate-message|agent-message)(?:\s[^>]*)?>([\s\S]*?)(?:<\/\1>|$)/gy
// One turn can deliver several messages; sticky, so malformed text is not searched again and again.
const NEXT_MESSAGE_ENVELOPE =
  /\s*(?:(?:Another Claude session sent a message|A message arrived from )[^\n]*?:\s*)?<(teammate-message|agent-message|cross-session-message|channel(?=\s+source=))(?:\s([^>]*))?>([\s\S]*?)(?:<\/\1>|$)/gy
// Claude's own state reports between teammates; any other JSON is what an agent wrote.
const TEAMMATE_STATUS =
  /^\s*\{\s*"type"\s*:\s*"(?:idle_notification|teammate_terminated|mode_set_request|task_(?:assignment|completed)|shutdown_(?:request|response|approved|rejected)|(?:plan_approval|(?:sandbox_)?permission)_(?:request|response))"[\s\S]*\}\s*$/
// Another session's `from` is an address, so its name goes first.
const MESSAGE_SENDER =
  /^(?:(?:[^>]*?\s)?(?:teammate_id|from-name|user)|(?:[^>]*?\s)?from)="([^"]+)"/
// A typed prompt can open with the same words as one of Claude's own notices.
const TYPED_NOTICE_WORDS =
  /^\s*(?:no response requested\.\s*\S|another claude session sent a message(?!(?: while you were working)?:)|a message arrived from (?![^\n]*while you were working:))/i
// Claude can also save a `!` command and its output as one text.
const BASH_INPUT_WITH_OUTPUT = /^\s*<bash-input>([\s\S]*?)<\/bash-input>\s*<bash-std(?:out|err)>/

function claudeShellText(text: string): string | null {
  const command = BASH_INPUT_WITH_OUTPUT.exec(text)?.[1]
  return command === undefined ? claudeBashInputAsTypedCommand(text) : `!${command}`
}

function claudeCommandText(text: string): string | null {
  const command = parseNativeChatCommandEnvelope(text)
  return command && (command.args ? `${command.name} ${command.args}` : command.name)
}

function claudeMessageTexts(text: string): string {
  return Array.from(text.matchAll(NEXT_MESSAGE_ENVELOPE))
    .filter(([, , , message]) => message.trim() && !TEAMMATE_STATUS.test(message))
    .map(([, , attributes = '', message]) => {
      const sender = MESSAGE_SENDER.exec(attributes)?.[1]
      return sender ? `${sender}: ${message.trim()}` : message
    })
    .join('\n')
}

/** Stand-in title for a harness turn: a command as "/name args", or a teammate or agent message's body. */
export function claudeHarnessTurnTitle(text: string): string | null {
  const command = claudeCommandText(text)
  if (command !== null) {
    return normalizeTitleText(command)
  }
  for (const [, , message] of text.matchAll(MESSAGE_ENVELOPE)) {
    if (TEAMMATE_STATUS.test(message)) {
      continue
    }
    const title = normalizeTitleText(message)
    if (title !== null) {
      return title
    }
  }
  return null
}

/** What a harness turn says without its markup; empty when nobody wrote any of it. */
export function claudeHarnessTurnPreview(content: unknown): string {
  const { blocks } = decodeSessionMessage('user', content, null, { includeTools: false })
  const texts = blocks.flatMap((block) =>
    block.kind === 'text' && !isEditorContextBlock(block.text)
      ? [{ type: 'text' as const, text: block.text }]
      : []
  )
  return dropClaudeLeadingSystemReminders(texts)
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .map((text) =>
      isKnownHarnessInjectedUserTurnText(text) && !TYPED_NOTICE_WORDS.test(text)
        ? (claudeShellText(text) ?? claudeCommandText(text) ?? claudeMessageTexts(text))
        : text
    )
    .filter(Boolean)
    .join('\n')
}
