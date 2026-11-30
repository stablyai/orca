import { describe, expect, it } from 'vitest'
import { slashCommands } from './rich-markdown-slash-command-catalog'
import { filterRichMarkdownSlashCommands } from './rich-markdown-slash-command-filter'

describe('slashCommands', () => {
  it('sets englishLabel to the label shown in the English UI', () => {
    // Tests run in English, so label is the translate() fallback string.
    for (const command of slashCommands) {
      expect(command.englishLabel).toBe(command.label)
    }
  })
})

describe('filterRichMarkdownSlashCommands', () => {
  it('finds a command by its English name when the label is translated', () => {
    const table = slashCommands.find((command) => command.id === 'table')!
    const translated = { ...table, label: '테이블' }
    expect(filterRichMarkdownSlashCommands([translated], 'table')).toEqual([translated])
    expect(filterRichMarkdownSlashCommands([translated], '테이블')).toEqual([translated])
  })
})
