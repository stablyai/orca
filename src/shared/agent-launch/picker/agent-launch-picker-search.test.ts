import { describe, expect, it } from 'vitest'
import { agentPickerSearchPattern } from './agent-launch-picker-search'

function highlighted(text: string, query: string): string[] {
  const pattern = agentPickerSearchPattern(query)
  return pattern ? [...text.matchAll(pattern)].map((match) => match[0]) : []
}

describe('agentPickerSearchPattern', () => {
  it('highlights Extra high labels when searching extra high or extra-high', () => {
    expect(highlighted('GPT-5.5 - Extra high', 'gpt extra high')).toEqual(['GPT', 'Extra high'])
    expect(highlighted('Claude Opus - Extra high', 'claude extra-high')).toEqual([
      'Claude',
      'Extra high'
    ])
    expect(highlighted('GPT-5.3 - Extra-high', 'extra high')).toEqual(['Extra-high'])
  })

  it('highlights both Extra high and XHigh labels when searching xhigh or extra high', () => {
    expect(highlighted('GPT-5.5 - Extra high', 'gpt xhigh')).toEqual(['GPT', 'Extra high'])
    expect(highlighted('GPT-5.3 Codex - XHigh', 'gpt extra high')).toEqual(['GPT', 'XHigh'])
    expect(highlighted('GPT-5.3 Codex - XHigh', 'xhigh')).toEqual(['XHigh'])
  })

  it('prefers the full Extra high match over shorter extra or high query tokens', () => {
    expect(highlighted('GPT-5.5 - Extra high', 'extra extra high')).toEqual(['Extra high'])
    expect(highlighted('GPT-5.5 - Extra high', 'high extra high')).toEqual(['Extra high'])
    expect(highlighted('GPT-5.5 - High', 'high extra high')).toEqual(['High'])
  })

  it('keeps standard token escaping, empty queries, and unrelated queries unchanged', () => {
    expect(agentPickerSearchPattern('')).toBeNull()
    expect(agentPickerSearchPattern('   ---  ')).toBeNull()
    expect(highlighted('GPT-5.5 - High', 'gpt 5.5 high')).toEqual(['GPT', '5.5', 'High'])
    expect(highlighted('Extra model', 'extra')).toEqual(['Extra'])
  })
})
