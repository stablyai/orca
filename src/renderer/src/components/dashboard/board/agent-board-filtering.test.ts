import { describe, expect, it } from 'vitest'
import type { DashboardCard } from '../../../../../shared/agent-status/presentation/dashboard-snapshot'
import { EMPTY_DASHBOARD_FILTERS } from './agent-board-filtering'
import { createDashboardBoardProjection } from './agent-board-projection'

function card(overrides: Partial<DashboardCard>): DashboardCard {
  return {
    paneKey: 'tab:leaf',
    ptyId: null,
    agentType: 'claude',
    bucket: 'working',
    dotState: 'working',
    task: '',
    repoId: 'repo-1',
    worktreeId: 'worktree-1',
    tabId: 'tab',
    leafId: null,
    repoName: 'orca',
    worktreeName: 'Docs',
    startedAt: 1,
    finishedAt: null,
    stateChangedAt: 1,
    unseen: false,
    ...overrides
  }
}

describe('dashboard card search', () => {
  it('matches worktree and repo names across composed and decomposed spellings', () => {
    const project = createDashboardBoardProjection()
    const cards = [
      card({ paneKey: 'decomposed', worktreeName: 'Café'.normalize('NFD') }),
      card({ paneKey: 'composed', repoName: '한글'.normalize('NFC'), worktreeName: 'Other' }),
      card({ paneKey: 'plain', worktreeName: 'Docs' })
    ]
    const visible = (search: string): string[] =>
      project(cards, true, search, EMPTY_DASHBOARD_FILTERS).lanes.working.paneKeys

    expect(visible('café'.normalize('NFC'))).toEqual(['decomposed'])
    expect(visible('café'.normalize('NFD'))).toEqual(['decomposed'])
    expect(visible('한글'.normalize('NFD'))).toEqual(['composed'])
    expect(visible('DOC')).toEqual(['plain'])
  })
})
