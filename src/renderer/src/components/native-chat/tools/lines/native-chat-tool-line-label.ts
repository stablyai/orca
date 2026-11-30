import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { NativeChatToolCallBlock } from '../../../../../../shared/native-chat/native-chat-types'
import type {
  NativeChatToolLineLabel,
  NativeChatToolRowVerb
} from '../../../../../../shared/native-chat/tools/native-chat-tool-line-label'
import {
  nativeChatFullCommand,
  nativeChatToolInputText
} from '../../../../../../shared/native-chat/tools/native-chat-tool-input-text'
import { summarizeToolInput } from '../../../../../../shared/native-chat/tools/native-chat-tool-summary'

export function nativeChatToolRowSummary(
  call: NativeChatToolCallBlock,
  label: NativeChatToolLineLabel
): { text: string; command: string | null } | null {
  if (label.filePath) {
    return null
  }
  const title = call.title?.trim()
  const command = label.fullCommand ?? (title ? nativeChatFullCommand(call.input) : null)
  const description =
    label.command && command ? nativeChatToolInputText(call.input, 'description') : null
  const text = summarizeToolInput(description?.trim() || title)
  const commandPreview = command === null ? '' : summarizeToolInput(command)
  const repeatsToolName =
    (command === null || label.command) && text.toLowerCase() === call.name.trim().toLowerCase()
  return text && text !== commandPreview && !repeatsToolName ? { text, command } : null
}

/** Keep literal translation call sites for extraction; parity tests match the shared mobile record. */
export function nativeChatToolRowVerb(
  verb: NativeChatToolRowVerb,
  t: Translate = translate
): string {
  switch (verb) {
    case 'running':
      return t('components.native-chat.tool.row.running', 'Running')
    case 'ran':
      return t('components.native-chat.tool.row.ran', 'Ran')
    case 'reading':
      return t('components.native-chat.tool.row.reading', 'Reading')
    case 'read':
      return t('components.native-chat.tool.row.read', 'Read')
    case 'triedRead':
      return t('components.native-chat.tool.row.triedRead', 'Tried to read')
    case 'editing':
      return t('components.native-chat.tool.row.editing', 'Editing')
    case 'edited':
      return t('components.native-chat.tool.row.edited', 'Edited')
    case 'triedEdit':
      return t('components.native-chat.tool.row.triedEdit', 'Tried to edit')
    case 'added':
      return t('components.native-chat.tool.row.added', 'Added')
    case 'deleted':
      return t('components.native-chat.tool.row.deleted', 'Deleted')
    case 'renamed':
      return t('components.native-chat.tool.row.renamed', 'Renamed')
    case 'subagent':
      return t('components.native-chat.tool.row.subagent', 'Subagent')
    case 'searching':
      return t('components.native-chat.tool.row.searching', 'Searching')
    case 'searched':
      return t('components.native-chat.tool.row.searched', 'Searched')
    case 'triedSearch':
      return t('components.native-chat.tool.row.triedSearch', 'Tried to search')
    case 'listing':
      return t('components.native-chat.tool.row.listing', 'Listing')
    case 'listed':
      return t('components.native-chat.tool.row.listed', 'Listed')
    case 'triedList':
      return t('components.native-chat.tool.row.triedList', 'Tried to list')
    case 'fetching':
      return t('components.native-chat.tool.row.fetching', 'Fetching')
    case 'fetched':
      return t('components.native-chat.tool.row.fetched', 'Fetched')
    case 'triedFetch':
      return t('components.native-chat.tool.row.triedFetch', 'Tried to fetch')
    case 'searchingWeb':
      return t('components.native-chat.tool.row.searchingWeb', 'Searching the web')
    case 'searchedWeb':
      return t('components.native-chat.tool.row.searchedWeb', 'Searched the web')
    case 'triedSearchWeb':
      return t('components.native-chat.tool.row.triedSearchWeb', 'Tried to search the web')
  }
}
