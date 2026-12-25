import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type * as ProjectScope from './wsl-drive-unc-project-scope'

// The scope and state checks have their own tests; here every requested repo is in scope.
vi.mock('./wsl-drive-unc-project-scope', async (importOriginal) => ({
  ...(await importOriginal<typeof ProjectScope>()),
  collectWslDriveUncScope: () => ({ repoIds: ['r1'], folderWorkspaceIds: [], refused: [] }),
  withNestedWslDriveUncProjects: (_scope: unknown, _distro: string, project: unknown) => project,
  wslDriveUncRefusedSplitBy: () => []
}))
vi.mock('./wsl-drive-unc-state-rewrite', () => ({
  rewriteWslDriveUncState: () => ({ state: {}, worktreeIds: new Map() }),
  wslDriveUncRewriteRoots: () => []
}))

const { startWslDriveUncConversion } = await import('./wsl-drive-unc-conversion-run')
const { listWslDriveUncConversions } = await import('./wsl-drive-unc-conversion-journal')

const repo: Repo = {
  id: 'r1',
  path: '\\\\wsl.localhost\\Ubuntu\\mnt\\c\\src\\app',
  displayName: 'app',
  badgeColor: '#000',
  addedAt: 0
}
const state = { repos: [repo], folderWorkspaces: [], projectGroups: [] }
const ENTRY = 'C:\\src\\app\\.git\\worktrees\\wt'

let dir = ''
const pause = vi.fn(async () => ({ panes: [] }))
const restart = vi.fn()
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wsl-drive-unc-run-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
  vi.clearAllMocks()
})

function deps(mounts: [] | null) {
  return {
    userDataPath: dir,
    profileId: 'p1',
    readDriveMounts: async () => mounts,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only repos, folders and groups are read; the rest is mocked.
    readProfileState: async () => state as unknown as PersistedState,
    runWindowsGit: async () => '.git',
    readWorktreeRecords: async () => [{ entry: ENTRY, link: '/mnt/c/src/wt/.git' }],
    checkFolder: async () => ({
      state: 'present' as const,
      link: '/mnt/c/src/app/.git/worktrees/wt'
    }),
    pause,
    restart,
    newMigrationId: () => 'm1',
    now: () => new Date(0)
  }
}

describe('starting a drive-path conversion', () => {
  it('refuses as retryable when the distro mounts could not be read, before pausing', async () => {
    const result = await startWslDriveUncConversion(deps(null), {
      distro: 'Ubuntu',
      repoIds: ['r1']
    })
    expect(result).toEqual({ outcome: 'refused', blockers: [{ kind: 'drive-mounts-unreadable' }] })
    expect(pause).not.toHaveBeenCalled()
  })

  it("goes past the project's repo on another host instead of refusing it", async () => {
    state.repos = [repo, { ...repo, id: 'r3', path: '/home/me/app', connectionId: 'ssh-1' }]
    try {
      await expect(
        startWslDriveUncConversion(deps([]), { distro: 'Ubuntu', repoIds: ['r1', 'r3'] })
      ).resolves.toMatchObject({ outcome: 'confirm-worktree-links' })
    } finally {
      state.repos = [repo]
    }
  })

  it('names a local repo off the drive as splitting the project, before pausing', async () => {
    // r2's same-id twin on another host, listed last, must not hide the local row.
    state.repos = [
      repo,
      { ...repo, id: 'r2', path: 'C:\\src\\other' },
      { ...repo, id: 'r2', path: '/home/me/other', connectionId: 'ssh-1' }
    ]
    try {
      await expect(
        startWslDriveUncConversion(deps([]), { distro: 'Ubuntu', repoIds: ['r1', 'r2'] })
      ).resolves.toEqual({
        outcome: 'refused',
        blockers: [
          {
            kind: 'state-conflict',
            detail: 'wsl_drive_unc_project_split',
            cause: 'project-split',
            repoIds: ['r2']
          }
        ]
      })
      expect(pause).not.toHaveBeenCalled()
    } finally {
      state.repos = [repo]
    }
  })

  it('asks before pointing WSL Git worktrees at Windows paths, then journals their links', async () => {
    const request = { distro: 'Ubuntu', repoIds: ['r1'] }
    await expect(startWslDriveUncConversion(deps([]), request)).resolves.toEqual({
      outcome: 'confirm-worktree-links',
      paths: ['C:\\src\\wt']
    })
    expect(pause).not.toHaveBeenCalled()
    expect(listWslDriveUncConversions(dir)).toEqual([])

    // Agreeing to a list the plan no longer matches asks again with the new list.
    await expect(
      startWslDriveUncConversion(deps([]), { ...request, acceptWorktreeLinks: ['C:\\src\\old'] })
    ).resolves.toEqual({ outcome: 'confirm-worktree-links', paths: ['C:\\src\\wt'] })
    expect(pause).not.toHaveBeenCalled()

    await startWslDriveUncConversion(deps([]), { ...request, acceptWorktreeLinks: ['C:\\src\\wt'] })
    expect(restart).toHaveBeenCalled()
    expect(listWslDriveUncConversions(dir)[0]?.worktreeLinks).toEqual([
      {
        record: { file: join(ENTRY, 'gitdir'), from: '/mnt/c/src/wt/.git', to: 'C:/src/wt/.git' },
        worktree: {
          file: 'C:\\src\\wt\\.git',
          from: '/mnt/c/src/app/.git/worktrees/wt',
          to: '../app/.git/worktrees/wt'
        }
      }
    ])
  })
})
