import type { SlashCommand } from './rich-markdown-slash-command-primitives'

export function filterRichMarkdownSlashCommands(
  commands: readonly SlashCommand[],
  rawQuery: string
): SlashCommand[] {
  const query = rawQuery.trim().toLowerCase()
  if (!query) {
    return [...commands]
  }

  return commands.filter((command) => {
    const haystack = [command.label, command.englishLabel, ...command.aliases]
      .join(' ')
      .toLowerCase()
    return haystack.includes(query)
  })
}
