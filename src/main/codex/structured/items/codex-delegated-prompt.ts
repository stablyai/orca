import type { AgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_DELEGATED_PROMPT_PRESENTATION } from '../../../../shared/agent-session/journal/agent-session-turn-notice'
import { decodeHtmlEntities } from '../../../../shared/text/html-entities'
import { readTextContent } from '../../app-server/codex-item-field-readers'
import type { CodexThreadItem } from './codex-thread-item-identity'

const DELEGATION =
  /^<codex_delegation>\n {2}<source_thread_id>[^<>\n]+<\/source_thread_id>\n {2}<input>([\s\S]+)<\/input>\n<\/codex_delegation>$/

/** The task text another Codex thread sent here, or null for any other item. */
export function codexDelegatedPrompt(item: CodexThreadItem): string | null {
  if (
    item.type !== 'functionCallOutput' ||
    (item.namespace !== 'codex_tui' && item.namespace !== 'codex_app') ||
    (item.name !== 'create_thread' && item.name !== 'send_message_to_thread')
  ) {
    return null
  }
  const input = readTextContent(item, 'output')?.match(DELEGATION)?.[1]
  return input ? decodeHtmlEntities(input) : null
}

export function codexDelegatedPromptBody(item: CodexThreadItem): AgentJournalItemBody | null {
  const text = codexDelegatedPrompt(item)
  return text === null
    ? null
    : {
        kind: 'status',
        tone: 'notice',
        text,
        presentation: AGENT_SESSION_DELEGATED_PROMPT_PRESENTATION
      }
}
