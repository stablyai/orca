import type { SlashCommandSuggestion } from '../../../../../../shared/native-chat/input/commands/native-chat-slash-commands'

/** Mouse Clear/Compact run a typed command, which replaces the draft; any draft content or attachment therefore disables them. Raw presence, never trimmed: whitespace is still typed input to preserve. */
export function nativeChatConversationButtonsDisabled(args: {
  disabled: boolean
  draft: string
  hasAttachments: boolean
}): boolean {
  return args.disabled || args.draft !== '' || args.hasAttachments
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
