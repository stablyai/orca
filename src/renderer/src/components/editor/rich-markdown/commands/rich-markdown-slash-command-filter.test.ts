import { describe, expect, it } from 'vitest'
import { textIcon, type SlashCommand } from './rich-markdown-slash-command-primitives'
import { filterRichMarkdownSlashCommands } from './rich-markdown-slash-command-filter'

describe('filterRichMarkdownSlashCommands', () => {
  it('matches lowercase queries against Turkish labels beginning with capital İ', () => {
    const commands: SlashCommand[] = [
      {
        id: 'bullet-list',
        label: 'Madde İşaretli Liste',
        englishLabel: 'Bullet List',
        aliases: [],
        icon: textIcon('•'),
        group: 'Basic blocks',
        description: 'Create a bullet list.',
        run: () => {}
      }
    ]

    expect(filterRichMarkdownSlashCommands(commands, 'işaretli')).toEqual(commands)
  })
})
