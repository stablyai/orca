import { expect, it } from 'vitest'
import type { WorktreeStatus } from '../../../../shared/worktree/row-display/worktree-status-rollup'
import { workingAgentCount } from './hosts-model'
import { buildLiveHosts } from './live-hosts'

it('counts workspaces whose agents are live as working', () => {
  const worktrees = ['t19', 't20', 't21', 'main'].map((id) => ({
    id,
    displayName: id,
    isArchived: false
  }))
  const statuses = new Map<string, WorktreeStatus>([
    ['t19', 'working'],
    ['t20', 'monitoring'],
    ['t21', 'permission'],
    ['f1', 'working']
  ])
  const [local] = buildLiveHosts({
    repos: [{ id: 'r1', displayName: 'QUIBO', connectionId: null }],
    worktreesOf: () => worktrees,
    folders: [{ id: 'f1', name: 'notes', connectionId: null }],
    sshTargetLabels: new Map(),
    statusOf: (id) => statuses.get(id)
  })
  const [quibo, folders] = local.orgs
  expect(workingAgentCount(quibo.agents)).toBe(2)
  expect(quibo.agents.map((a) => a.state)).toEqual(['working', 'working', 'blocked', 'idle'])
  expect(workingAgentCount(folders.agents)).toBe(1)
})
