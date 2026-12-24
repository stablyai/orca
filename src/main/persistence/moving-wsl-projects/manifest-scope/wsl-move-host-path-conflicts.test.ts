// The host's commit refuses a whole move over one folder that is already another project there
// (orcad_migration_repository_path_conflict). The plan leaves such a project here, listed.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import { planWslMove, type WslMoveHostHolding } from './wsl-move-delta-plan'

const W = { letter: 'W', share: '\\\\wsl.localhost\\Ubuntu' }

const repo = (id: string, path: string): Repo => ({
  id,
  path,
  displayName: id,
  badgeColor: '#000',
  addedAt: 0
})

const holding = (repos: { id: string; path: string }[]): WslMoveHostHolding => ({
  repoIds: repos.map((row) => row.id),
  folderWorkspaceIds: [],
  highestGeneration: 0,
  repos
})

describe('a move planned against the host it goes to', () => {
  let userDataPath: string
  beforeEach(() => {
    userDataPath = mkdtempSync(join(tmpdir(), 'wsl-move-path-conflict-'))
  })
  afterEach(() => {
    rmSync(userDataPath, { recursive: true, force: true })
  })

  const plan = (repos: Repo[], host: WslMoveHostHolding) =>
    planWslMove(
      userDataPath,
      {
        repos,
        folderWorkspaces: [],
        projectGroups: [],
        workspaceSession: { tabsByWorktree: {} }
      },
      'Ubuntu',
      host,
      undefined,
      { mappedDrives: [W] }
    )

  it('leaves out a folder the host has as another project, or one this move names twice', () => {
    const result = plan(
      [
        repo('app', '\\\\wsl.localhost\\Ubuntu\\home\\me\\app'),
        repo('site', '\\\\wsl.localhost\\Ubuntu\\home\\me\\site'),
        // The same Linux folder through a mapped drive: the host would see two projects at it.
        repo('site-again', 'W:\\home\\me\\site')
      ],
      holding([{ id: 'added-on-host', path: '/home/me/app' }])
    )
    expect(result).toMatchObject({ outcome: 'ready', plan: { repoIds: ['site'] } })
    expect(result.outcome === 'ready' && result.plan.refused).toEqual([
      { kind: 'repo', id: 'app', reason: 'host-path-conflict' },
      { kind: 'repo', id: 'site-again', reason: 'move-path-duplicate' }
    ])
  })

  it('says why when every project left is such a folder', () => {
    expect(
      plan(
        [repo('app', '\\\\wsl.localhost\\Ubuntu\\home\\me\\app')],
        holding([{ id: 'added-on-host', path: '/home/me/app' }])
      )
    ).toEqual({
      outcome: 'refused',
      code: 'wsl_move_nothing_new',
      refused: [{ kind: 'repo', id: 'app', reason: 'host-path-conflict' }]
    })
  })

  it('lists a project the host already holds at its folder as held, not as a conflict', () => {
    // A re-run after "Use on this computer again": the host's row at that folder is this project.
    const result = plan(
      [
        repo('app', '\\\\wsl.localhost\\Ubuntu\\home\\me\\app'),
        repo('site', '\\\\wsl.localhost\\Ubuntu\\home\\me\\site')
      ],
      holding([{ id: 'app', path: '/home/me/app' }])
    )
    expect(result).toMatchObject({
      outcome: 'ready',
      plan: { repoIds: ['site'], heldByHost: [{ kind: 'repo', id: 'app' }], refused: [] }
    })
  })
})
