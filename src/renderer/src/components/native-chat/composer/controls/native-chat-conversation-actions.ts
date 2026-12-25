import type { SlashCommandSuggestion } from '../../../../../../shared/native-chat/input/commands/native-chat-slash-commands'
import {
  buildNativeChatPickerItems,
  type NativeChatPickerItem
} from '../../../../../../shared/native-chat/input/composer/native-chat-picker-items'

/** Mouse Clear/Compact run a typed command, which replaces the draft; any draft content or attachment therefore disables them. Raw presence, never trimmed: whitespace is still typed input to preserve. */
export function nativeChatConversationButtonsDisabled(args: {
  disabled: boolean
  draft: string
  hasAttachments: boolean
}): boolean {
  return args.disabled || args.draft !== '' || args.hasAttachments
}

/** Filter before building picker items so the menu's 50-row limit cannot hide a catalog command past row 50. */
export function runNativeChatConversationCommand(
  commands: readonly SlashCommandSuggestion[],
  name: string,
  dispatch: (item: Extract<NativeChatPickerItem, { kind: 'command' }>) => void
): void {
  const item = buildNativeChatPickerItems(
    commands.filter((entry) => entry.name === name),
    [],
    '',
    '/'
  ).find((entry) => entry.kind === 'command' && entry.name === name)
  if (item?.kind === 'command') {
    dispatch(item)
  }
}

/** Which mouse commands the catalog offers. Compact instructions only add the `[instructions]` hint; the bare command stays offered without them. */
export function nativeChatCatalogConversationCommands(
  commands: readonly SlashCommandSuggestion[]
): { clear: boolean; compact: boolean } {
  return {
    clear: commands.some((entry) => entry.name === 'clear'),
    compact: commands.some((entry) => entry.name === 'compact')
  }
}
