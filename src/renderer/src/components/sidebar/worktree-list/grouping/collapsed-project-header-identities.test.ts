import { describe, expect, it } from 'vitest'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { GroupHeaderRow, Row } from '../../../../../../shared/sidebar-list/row-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { getWorktreeIdentitiesByHost } from '../../../../../../shared/sidebar-list/sections/group-sections'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { buildRows } from './build-rows.test-fixture'
import { remoteRepo, remoteWorktree, repo, worktree } from './worktree-list-groups-test-fixtures'

const second: Worktree = { ...worktree, id: 'wt-2', path: '/tmp/orca-second' }

function projectHeader(rows: readonly Row[], repoId: string): GroupHeaderRow {
  const header = rows.find(
    (row): row is GroupHeaderRow => row.type === 'header' && row.repo?.id === repoId
  )
  if (!header) {
    throw new Error(`no header for ${repoId}`)
  }
  return header
}

function rowsFor(collapsed: boolean): Row[] {
  const repoMap = new Map<string, Repo>([[repo.id, repo]])
  const plain = buildRows('repo', [worktree, second], repoMap, null, new Set())
  const key = projectHeader(plain, repo.id).key
  return collapsed ? buildRows('repo', [worktree, second], repoMap, null, new Set([key])) : plain
}

describe('collapsed project header workspaces (#27439)', () => {
  it('lists a collapsed project’s hidden workspaces so its header can show their agents', () => {
    const header = projectHeader(rowsFor(true), repo.id)

    expect([...(header.collapsedWorktreeIdentities?.values() ?? [])].flat()).toEqual([
      getWorktreeHostIdentity(worktree),
      getWorktreeHostIdentity(second)
    ])
  })

  it('lists none while the project is expanded, where each row shows its own', () => {
    expect(projectHeader(rowsFor(false), repo.id).collapsedWorktreeIdentities).toBeUndefined()
  })

  it('keys each workspace by the host it runs on, like the per-host header copies', () => {
    const repos = new Map<string, Repo>([
      [repo.id, repo],
      [remoteRepo.id, remoteRepo]
    ])

    const byHost = getWorktreeIdentitiesByHost(
      [worktree, remoteWorktree],
      (item) => repos.get(item.repoId),
      'local'
    )

    expect(byHost.get('local')).toEqual([getWorktreeHostIdentity(worktree)])
    expect(byHost.get('ssh:gpu-vm')).toEqual([getWorktreeHostIdentity(remoteWorktree)])
  })
})
