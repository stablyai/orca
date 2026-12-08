import { describe, expect, it } from 'vitest'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { groupResourceReposByHost } from './resource-host-groups'
import type { UnifiedProjectGroup, UnifiedWorktreeRow } from './resource-usage-merge-types'

function row(worktreeId: string, memory: number | null): UnifiedWorktreeRow {
  return {
    worktreeId,
    worktreeName: worktreeId,
    repoId: 'repo',
    repoName: 'repo',
    cpu: memory === null ? null : 1,
    memory,
    history: [],
    hasLocalSamples: memory !== null,
    isRemote: false,
    sessions: [],
    browsers: []
  }
}

function repo(repoId: string, worktrees: UnifiedWorktreeRow[]): UnifiedProjectGroup {
  return { repoId, repoName: repoId, cpu: null, memory: null, hasRemoteChildren: false, worktrees }
}

const HOST_OF: Record<string, ExecutionHostId> = {
  local1: 'local',
  local2: 'local',
  zed: 'runtime:zed',
  beta: 'runtime:beta'
}
const LABELS: Record<string, string> = {
  local: 'This computer',
  'runtime:zed': 'zed',
  'runtime:beta': 'beta',
  'runtime:old': 'old'
}

describe('groupResourceReposByHost', () => {
  it('puts this computer first, other hosts by name, and splits a project across hosts', () => {
    const shared = repo('shared', [row('zed', 30), row('local1', 10), row('beta', null)])
    const localOnly = repo('local-only', [row('local2', 5)])
    const groups = groupResourceReposByHost(
      [shared, localOnly],
      (r) => HOST_OF[r.worktreeId],
      (id) => LABELS[id],
      new Map([['runtime:old', { status: 'update-required', reason: 'update' }]])
    )

    expect(groups.map((g) => g.hostId)).toEqual([
      'local',
      'runtime:beta',
      'runtime:old',
      'runtime:zed'
    ])
    expect(groups.map((g) => g.label)).toEqual(['This computer', 'beta', 'old', 'zed'])
    expect(groups[0].repos.map((r) => [r.repoId, r.worktrees.map((w) => w.worktreeId)])).toEqual([
      ['shared', ['local1']],
      ['local-only', ['local2']]
    ])
    // A project on one host keeps its object, so its sorted rows stay cached.
    expect(groups[0].repos[1]).toBe(localOnly)
    expect(groups[3].repos[0]).toMatchObject({ memory: 30, cpu: 1 })
    expect(groups[1].repos[0]).toMatchObject({ memory: null, cpu: null })
    expect(groups[2]).toMatchObject({ repos: [], notice: { status: 'update-required' } })
  })

  it('always lists this computer, even with nothing running there', () => {
    const groups = groupResourceReposByHost(
      [repo('r', [row('zed', 1)])],
      (r) => HOST_OF[r.worktreeId],
      (id) => LABELS[id]
    )
    expect(groups.map((g) => g.hostId)).toEqual(['local', 'runtime:zed'])
    expect(groups[0].repos).toEqual([])
  })
})
