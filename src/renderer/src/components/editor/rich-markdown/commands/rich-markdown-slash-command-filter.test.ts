import { describe, expect, it } from 'vitest'
import { slashCommands } from './rich-markdown-slash-command-catalog'
import type { SlashCommand, SlashCommandId } from './rich-markdown-slash-command-primitives'
import { filterRichMarkdownSlashCommands } from './rich-markdown-slash-command-filter'

function withLabel(id: SlashCommandId, label: string): SlashCommand {
  const command = slashCommands.find((candidate) => candidate.id === id)!
  return { ...command, label }
}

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

  it('matches composed Hangul labels with a decomposed query', () => {
    const table = withLabel('table', '테이블')
    const quote = withLabel('blockquote', '인용')
    const commands = [table, quote]
    expect(filterRichMarkdownSlashCommands(commands, '테이블'.normalize('NFD'))).toEqual([table])
    expect(filterRichMarkdownSlashCommands(commands, '테이'.normalize('NFD'))).toEqual([table])
    expect(filterRichMarkdownSlashCommands(commands, '인용'.normalize('NFD'))).toEqual([quote])
  })

  it('matches Latin letters with diacritics in either normalization form', () => {
    const composed = withLabel('blockquote', 'Citação')
    const lowerQuery = 'citação'.normalize('NFD')
    const upperQuery = 'CITAÇÃO'.normalize('NFD')
    expect(filterRichMarkdownSlashCommands([composed], lowerQuery)).toEqual([composed])
    expect(filterRichMarkdownSlashCommands([composed], upperQuery)).toEqual([composed])

    const decomposed = withLabel('blockquote', 'Citação'.normalize('NFD'))
    const composedQuery = 'citação'.normalize('NFC')
    expect(filterRichMarkdownSlashCommands([decomposed], composedQuery)).toEqual([decomposed])
  })

  it('composes after lowercasing so case mappings stay comparable', () => {
    // Capital J + caron has no composed form, but its lowercase j + caron composes to ǰ.
    const composed = withLabel('table', '\u01F0')
    const decomposed = withLabel('table', 'J\u030C')
    expect(filterRichMarkdownSlashCommands([composed], 'J\u030C')).toEqual([composed])
    expect(filterRichMarkdownSlashCommands([decomposed], '\u01F0')).toEqual([decomposed])
  })

  it('does not fold diacritics or compatibility jamo', () => {
    const cafe = withLabel('table', 'Café')
    const decomposedCafe = withLabel('table', 'Cafe\u0301')
    expect(filterRichMarkdownSlashCommands([cafe, decomposedCafe], 'cafe')).toEqual([])

    const table = withLabel('table', '테이블')
    expect(filterRichMarkdownSlashCommands([table], 'ㅌ')).toEqual([])
    expect(filterRichMarkdownSlashCommands([table], 'ㅌㅇㅂ')).toEqual([])
    // A lone leading consonant jamo stays uncomposed, so a mid-syllable query does not match.
    expect(filterRichMarkdownSlashCommands([table], '테이\u1107')).toEqual([])
  })

  it('keeps English matching and catalog order unchanged', () => {
    expect(filterRichMarkdownSlashCommands(slashCommands, '')).toEqual(slashCommands)
    expect(filterRichMarkdownSlashCommands(slashCommands, '  ')).toEqual(slashCommands)
    const headings = filterRichMarkdownSlashCommands(slashCommands, 'HEADING')
    expect(headings.length).toBeGreaterThan(1)
    expect(headings).toEqual(slashCommands.filter((command) => headings.includes(command)))
    const quotes = filterRichMarkdownSlashCommands(slashCommands, 'blockquote')
    expect(quotes.map((command) => command.id)).toEqual(['blockquote'])
  })
})
