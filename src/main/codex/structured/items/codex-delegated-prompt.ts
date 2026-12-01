import { decodeHtmlEntities } from '../../../../shared/text/html-entities'
import { readTextContent } from '../../app-server/codex-item-field-readers'
import type { CodexThreadItem } from './codex-thread-item-identity'

const DELEGATION =
  /^<codex_delegation>\n {2}<source_thread_id>([^<>\n]+)<\/source_thread_id>\n {2}<input>([\s\S]+)<\/input>\n<\/codex_delegation>$/

export function codexDelegatedPrompt(item: CodexThreadItem): string | null {
  if (
    (item.namespace !== 'codex_tui' && item.namespace !== 'codex_app') ||
    (item.name !== 'create_thread' && item.name !== 'send_message_to_thread')
  ) {
    return null
  }
  const output = readTextContent(item, 'output')
  const [, source, input] = output?.match(DELEGATION) ?? []
  if (!source || !input) {
    return null
  }
  return `Task delegated from Codex thread ${decodeHtmlEntities(source)}.\n\n${decodeHtmlEntities(input)}`
}
