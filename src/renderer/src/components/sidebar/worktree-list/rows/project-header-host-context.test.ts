import { describe, expect, it } from 'vitest'
import type { ExecutionHostRegistryEntry } from '../../../../../../shared/execution-host/execution-host-registry-entry'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { GroupHeaderRow } from '../../../../../../shared/sidebar-list/row-types'
import { getProjectHeaderHostSummaries } from './project-header-host-context'

const repo = (id: string, extra: Partial<Repo> = {}): Repo => ({
  id,
  path: `/r/${id}`,
  displayName: id,
  badgeColor: '#000',
  addedAt: 0,
  ...extra
})

const hosts: ExecutionHostRegistryEntry[] = [
  { id: 'local', kind: 'local', label: 'Local Mac', detail: 'This computer', health: 'local' },
  { id: 'ssh:box', kind: 'ssh', label: 'demo-host', detail: 'Docker host', health: 'available' },
  {
    id: 'runtime:env',
    kind: 'runtime',
    label: 'Windows PC',
    detail: 'Runtime host',
    health: 'available'
  }
]

describe('getProjectHeaderHostSummaries', () => {
  it('summarizes a project header across its host registrations in host order', () => {
    const local = repo('p')
    const remote = repo('p', { connectionId: 'box' })
    const row: GroupHeaderRow = {
      type: 'header',
      key: 'project:p',
      label: 'p',
      count: 3,
      icon: { kind: 'project' },
      repo: local,
      hostRepos: new Map([
        ['ssh:box', remote],
        ['local', local]
      ]),
      hostWorktreeCounts: new Map([
        ['local', 2],
        ['ssh:box', 1]
      ])
    }
    expect(getProjectHeaderHostSummaries({ rows: [row], hosts }).get('project:p')).toEqual({
      hosts: [
        { hostId: 'local', label: 'Local Mac', detail: 'This computer', count: 2 },
        { hostId: 'ssh:box', label: 'demo-host', detail: 'Docker host', count: 1 }
      ],
      total: 3
    })
  })

  it('includes hosts whose worktrees have no matching repo registration', () => {
    const local = repo('p')
    const row: GroupHeaderRow = {
      type: 'header',
      key: 'project:p',
      label: 'p',
      count: 2,
      icon: { kind: 'project' },
      repo: local,
      hostRepos: new Map([['local', local]]),
      hostWorktreeCounts: new Map([
        ['local', 1],
        ['runtime:env', 1]
      ]),
      hostWorktreeIds: new Map([
        ['local', ['p-local']],
        ['runtime:env', ['p-runtime']]
      ])
    }
    expect(getProjectHeaderHostSummaries({ rows: [row], hosts }).get('project:p')).toEqual({
      hosts: [
        { hostId: 'local', label: 'Local Mac', detail: 'This computer', count: 1 },
        { hostId: 'runtime:env', label: 'Windows PC', detail: 'Runtime host', count: 1 }
      ],
      total: 2
    })
  })

  it('omits single-host headers and localized host-section copies', () => {
    const local = repo('p')
    const single: GroupHeaderRow = {
      type: 'header',
      key: 'project:p',
      label: 'p',
      count: 1,
      icon: { kind: 'project' },
      repo: local,
      hostId: 'local'
    }
    expect(getProjectHeaderHostSummaries({ rows: [single], hosts }).size).toBe(0)
  })
})
