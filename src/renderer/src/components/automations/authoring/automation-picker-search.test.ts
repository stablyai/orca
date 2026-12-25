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

  it('keeps cmdk ranking, including its case-match preference, for an ASCII query', () => {
    const worktrees = [{ displayName: 'api-server' }, { displayName: 'API gateway' }]
    expect(names(filterWorkspaceComboboxOptions(worktrees, 'API'))).toEqual([
      'API gateway',
      'api-server'
    ])
  })

  it('finds a same-named workspace by the branch its row shows, and only by a shown branch', () => {
    const worktrees = [
      { id: 'retry', displayName: 'Checkout fixes', branch: 'refs/heads/checkout-retry' },
      { id: 'taxes', displayName: 'Checkout fixes', branch: 'refs/heads/checkout-taxes' },
      { id: 'nfd', displayName: 'Checkout fixes', branch: 'refs/heads/über'.normalize('NFD') },
      { id: 'folder', displayName: 'Checkout fixes' },
      { id: 'unique', displayName: 'Billing', branch: 'refs/heads/old-taxes' }
    ]
    const ids = (query: string): string[] =>
      filterWorkspaceComboboxOptions(worktrees, query).map((worktree) => worktree.id)
    expect(ids('taxes')).toEqual(['taxes'])
    expect(ids('Checkout fixes · checkout-taxes')).toEqual(['taxes'])
    expect(ids('Checkout fixes checkout-taxes')).toEqual(['taxes'])
    expect(ids('über'.normalize('NFC'))).toEqual(['nfd'])
    expect(ids('refs/heads')).toEqual([])
    expect(ids('undefined')).toEqual([])
  })

  it('lists the workspace whose shown branch matches first when the shared name also matches', () => {
    const worktrees = ['checkout-retry', 'hotfix', 'checkout-fe'].map((branch) => ({
      displayName: 'Checkout fixes',
      branch
    }))
    const branches = (query: string): string[] =>
      filterWorkspaceComboboxOptions(worktrees, query).map((worktree) => worktree.branch)
    expect(branches('hotfix')).toEqual(['hotfix', 'checkout-retry', 'checkout-fe'])
    expect(branches('checkout-fe')).toEqual(['checkout-fe', 'checkout-retry', 'hotfix'])
    expect(branches('Checkout')).toEqual(['checkout-retry', 'hotfix', 'checkout-fe'])
  })

  it('ranks every name match, however weak, above a match that needs the branch', () => {
    const worktrees = [
      { displayName: 'Checkout', branch: 'refs/heads/api' },
      { displayName: 'Checkout', branch: 'refs/heads/main' },
      { displayName: 'a plain index', branch: 'refs/heads/main' },
      { displayName: 'api-server', branch: 'refs/heads/main' }
    ]
    expect(names(filterWorkspaceComboboxOptions(worktrees, 'api'))).toEqual([
      'api-server',
      'a plain index',
      'Checkout'
    ])
  })
})
