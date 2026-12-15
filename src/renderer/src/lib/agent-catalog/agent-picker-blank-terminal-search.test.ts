import { expect, it } from 'vitest'
import { agentPickerBlankTerminalMatches } from './agent-picker-search'

it('matches word prefixes of the shown label as well as the English terms', () => {
  expect(agentPickerBlankTerminalMatches('leeres', 'Leeres Terminal')).toBe(true)
  expect(agentPickerBlankTerminalMatches('LEER term', 'Leeres Terminal')).toBe(true)
  expect(agentPickerBlankTerminalMatches('пуст', 'Пустой терминал')).toBe(true)
  // A label with no spaces is one word, matched from its start.
  expect(agentPickerBlankTerminalMatches('空白', '空白终端')).toBe(true)
  expect(agentPickerBlankTerminalMatches('blank', 'Leeres Terminal')).toBe(true)
  expect(agentPickerBlankTerminalMatches('bt', 'Leeres Terminal')).toBe(true)
})

it('stays prefix-only, so fuzzy and mid-word queries miss (#41271)', () => {
  expect(agentPickerBlankTerminalMatches('anti', 'Blank Terminal')).toBe(false)
  expect(agentPickerBlankTerminalMatches('eres', 'Leeres Terminal')).toBe(false)
  expect(agentPickerBlankTerminalMatches('终端', '空白终端')).toBe(false)
  expect(agentPickerBlankTerminalMatches('leeres')).toBe(false)
})
