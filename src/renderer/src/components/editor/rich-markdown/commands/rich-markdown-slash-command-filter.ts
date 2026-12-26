import type { SlashCommand } from './rich-markdown-slash-command-primitives'
import { foldDottedI } from '#shared/palette-match/normalized-text'

function toSlashSearchKey(value: string): string {
  return foldDottedI(value.normalize('NFC').toLowerCase())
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
