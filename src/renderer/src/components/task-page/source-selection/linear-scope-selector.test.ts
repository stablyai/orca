import { describe, expect, it } from 'vitest'
import type { LinearTeam, LinearWorkspace } from '../../../../../shared/linear/workspace-types'
import { filterLinearScopeTeams } from './linear-scope-selector'

const workspace: LinearWorkspace = {
  id: 'w1',
  organizationId: 'org-1',
  organizationName: 'Atelier Génial'.normalize('NFD'),
  displayName: 'Atelier',
  email: null
}
const workspaceById = new Map([[workspace.id, workspace]])

const teams: LinearTeam[] = [
  { id: 't1', name: 'Café Core'.normalize('NFD'), key: 'CORE' },
  { id: 't2', name: 'Münich'.normalize('NFC'), key: 'MUC' },
  { id: 't3', name: 'Platform', key: 'PLT', workspaceId: 'w1' },
  { id: 't4', name: 'Docs', key: 'DOC' }
]

const ids = (query: string): string[] =>
  filterLinearScopeTeams(teams, query, workspaceById).map((team) => team.id)

describe('filterLinearScopeTeams', () => {
  it('matches NFD-stored team names with NFC queries and vice versa', () => {
    expect(ids('café'.normalize('NFC'))).toEqual(['t1'])
    expect(ids('münich'.normalize('NFD'))).toEqual(['t2'])
  })

  it('matches a decomposed workspace organization name', () => {
    expect(ids('génial'.normalize('NFC'))).toEqual(['t3'])
  })

  it('keeps plain substring and key matches', () => {
    expect(ids('cafe')).toEqual(['t1'])
    expect(ids('muc')).toEqual(['t2'])
    expect(ids('plat')).toEqual(['t3'])
    expect(filterLinearScopeTeams(teams, '   ', workspaceById)).toHaveLength(4)
  })
})
