import { describe, expect, it } from 'vitest'
import type { DashboardCard } from '../../../../../shared/agent-status/presentation/dashboard-snapshot'
import { toComposedSearchQuery } from '../../../../../shared/quick-open/quick-open-path-search'
import { EMPTY_DASHBOARD_FILTERS, matchesDashboardCard } from './agent-board-filtering'

const card = (repoName: string, worktreeName: string): DashboardCard => ({
  paneKey: worktreeName,
  ptyId: null,
  agentType: 'claude',
  bucket: 'working',
  dotState: 'working',
  task: '',
  repoId: 'repo',
  worktreeId: worktreeName,
  tabId: 'tab',
  leafId: null,
  repoName,
  worktreeName,
  startedAt: 1,
  finishedAt: null,
  stateChangedAt: 1,
  unseen: false
})

const matches = (target: DashboardCard, search: string): boolean =>
  matchesDashboardCard(target, toComposedSearchQuery(search), EMPTY_DASHBOARD_FILTERS)

describe('matchesDashboardCard search', () => {
  it('matches names across composed and decomposed Unicode forms', () => {
    const decomposed = card('topo', 'Café-한글'.normalize('NFD'))
    const composed = card('Café-한글'.normalize('NFC'), 'main')

    expect(matches(decomposed, 'CAFÉ-한글'.normalize('NFC'))).toBe(true)
    expect(matches(decomposed, 'cafe')).toBe(true)
    expect(matches(composed, 'café-한글'.normalize('NFD'))).toBe(true)
    expect(matches(composed, 'cafe')).toBe(false)
  })
})
