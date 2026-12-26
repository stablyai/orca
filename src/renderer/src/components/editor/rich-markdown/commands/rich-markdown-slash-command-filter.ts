import type { SlashCommand } from './rich-markdown-slash-command-primitives'

// Why: typed or pasted text can be decomposed (NFD) while catalog labels are composed (NFC).
// Lowercase first so a case mapping can't leave the compared text outside NFC.
function toSlashSearchKey(value: string): string {
  return value.toLowerCase().replaceAll('\u0307', '').normalize('NFC')
}

export function filterRichMarkdownSlashCommands(
  commands: readonly SlashCommand[],
  rawQuery: string
): SlashCommand[] {
  const query = toSlashSearchKey(rawQuery.trim())
  if (!query) {
    return [...commands]
  }

  return commands.filter((command) => {
    const haystack = toSlashSearchKey(
      [command.label, command.englishLabel, ...command.aliases].join(' ')
    )
    return haystack.includes(query)
  })
}
