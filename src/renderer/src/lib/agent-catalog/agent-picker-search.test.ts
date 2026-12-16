import { describe, expect, it } from 'vitest'
import { agentPickerBlankTerminalMatches } from './agent-picker-search'

describe('agentPickerBlankTerminalMatches', () => {
  it('matches word prefixes of the shown label as well as the English terms', () => {
    expect(agentPickerBlankTerminalMatches('leeres', 'Leeres Terminal')).toBe(true)
    expect(agentPickerBlankTerminalMatches('пуст', 'Пустой терминал')).toBe(true)
    expect(agentPickerBlankTerminalMatches('终端', '空白终端')).toBe(true)
    expect(agentPickerBlankTerminalMatches('空白终端', '空白终端')).toBe(true)
    expect(agentPickerBlankTerminalMatches('ターミナル', 'ブランクターミナル')).toBe(true)
    expect(agentPickerBlankTerminalMatches('blank', 'Leeres Terminal')).toBe(true)
  })

  it('stays prefix-only so unrelated agent queries do not list it', () => {
    expect(agentPickerBlankTerminalMatches('anti', 'Blank Terminal')).toBe(false)
    expect(agentPickerBlankTerminalMatches('eres', 'Leeres Terminal')).toBe(false)
  })
})
