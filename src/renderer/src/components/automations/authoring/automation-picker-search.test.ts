import { describe, expect, it } from 'vitest'
import {
  filterAutomationProjectBots,
  filterWorkspaceComboboxOptions
} from './automation-picker-search'

const names = (items: readonly { displayName: string }[]): string[] =>
  items.map((item) => item.displayName)

describe('automation picker search', () => {
  it('matches a workspace name macOS stored decomposed (NFD) from a composed query', () => {
    const decomposed = 'Café'.normalize('NFD')
    const worktrees = [{ displayName: decomposed }, { displayName: 'other' }]
    expect(names(filterWorkspaceComboboxOptions(worktrees, 'Café'))).toEqual([decomposed])
  })

  it('matches a bot name macOS stored decomposed (NFD) from a composed query', () => {
    const bots = [{ name: 'Zürich bot'.normalize('NFD') }, { name: 'other' }]
    expect(filterAutomationProjectBots(bots, 'Zürich')).toEqual([bots[0]])
  })

  it('matches an ASCII query against a decomposed (NFD) name through the plain path', () => {
    const decomposed = 'Café'.normalize('NFD')
    const worktrees = [{ displayName: decomposed }, { displayName: 'other' }]
    expect(names(filterWorkspaceComboboxOptions(worktrees, 'cafe'))).toEqual([decomposed])
    const bots = [{ name: decomposed }, { name: 'other' }]
    expect(filterAutomationProjectBots(bots, 'cafe')).toEqual([bots[0]])
  })

  it('matches a Greek name whose final sigma differs from the typed one', () => {
    const worktrees = [{ displayName: 'ΟΔΗΓΙΕΣ' }, { displayName: 'other' }]
    expect(names(filterWorkspaceComboboxOptions(worktrees, 'οδηγιεσ'))).toEqual(['ΟΔΗΓΙΕΣ'])
    const bots = [{ name: 'ΟΔΗΓΙΕΣ' }, { name: 'other' }]
    expect(filterAutomationProjectBots(bots, 'οδηγιεσ')).toEqual([bots[0]])
  })

  it('keeps cmdk ranking, including its case-match preference, for an ASCII query', () => {
    const worktrees = [{ displayName: 'api-server' }, { displayName: 'API gateway' }]
    expect(names(filterWorkspaceComboboxOptions(worktrees, 'API'))).toEqual([
      'API gateway',
      'api-server'
    ])
  })
})
