import { describe, expect, it } from 'vitest'
import {
  botProjectBindingIsStandalone,
  botProjectBindingRows,
  toggleBotProjectBinding
} from './bot-project-binding-model'

const projects = [{ id: 'a' }]

describe('bot project binding model', () => {
  it('keeps unresolved bound ids as rows so they can be removed individually', () => {
    const rows = botProjectBindingRows(['missing', 'a'], projects)
    expect(rows.map((row) => [row.kind, row.id])).toEqual([
      ['missing', 'missing'],
      ['project', 'a']
    ])
    expect(rows[0]).toBeDefined()
    expect(botProjectBindingIsStandalone(['missing'])).toBe(false)
    expect(botProjectBindingIsStandalone([])).toBe(true)
  })

  it('replaces the single binding on hosts without multi-Project support', () => {
    expect(toggleBotProjectBinding(['a'], 'b', false)).toEqual(['b'])
    expect(toggleBotProjectBinding(['a'], 'b', true)).toEqual(['a', 'b'])
    expect(toggleBotProjectBinding(['a'], 'a', false)).toEqual([])
    const full = Array.from({ length: 20 }, (_, index) => `p${index}`)
    expect(toggleBotProjectBinding(full, 'p20', true)).toEqual(full)
  })
})
