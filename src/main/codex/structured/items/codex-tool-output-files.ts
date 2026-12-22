import { storeToolOutputFiles } from '../../../native-chat/agent-session-attachments/tool-output-files'
import { readRecord } from '../../app-server/codex-item-field-readers'
import type { CodexHelperName } from './codex-collab-agent-item-translation'
import { codexJournalItem, type CodexJournalItem } from './codex-structured-item-translation'
import type { CodexThreadItem } from './codex-thread-item-identity'

/** An item's row; a live MCP or dynamic tool's also names the files it returned, which history never stores. */
export function codexJournalItemFrom(
  source: 'live' | 'history',
  item: CodexThreadItem,
  helperName?: CodexHelperName,
  started?: CodexThreadItem
): CodexJournalItem {
  const translated = codexJournalItem(item, helperName, started)
  if (source !== 'live' || translated.body?.kind !== 'tool-call') {
    return translated
  }
  const content =
    item.type === 'mcpToolCall'
      ? readRecord(item.result).content
      : item.type === 'dynamicToolCall'
        ? item.contentItems
        : undefined
  return { ...translated, body: { ...translated.body, ...storeToolOutputFiles(content) } }
}
