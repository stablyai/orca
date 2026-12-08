import { describe, expect, it, vi } from 'vitest'
import type { Project } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import { repairWslDriveProjectWorktrees } from './wsl-drive-project-worktree-repair'

const repo = { id: 'r1', path: 'C:\\src\\app', displayName: 'app' } as Repo
const project = { id: 'p1', sourceRepoIds: ['r1'] } as unknown as Project

/**
 * Git for Windows can't run here, so this stands in for its records: `links` is what
 * `<commonDir>/worktrees/*\/gitdir` holds, and `worktree repair` rewrites the named ones as
 * Git for Windows would (drive paths), leaving every other record alone.
 */
function fixture(links: string[], { repairs = true } = {}) {
  const records = [...links]
  const runWindowsGit = vi.fn(async (args: string[]) => {
    if (args[0] === 'rev-parse') {
      return '.git\n'
    }
    if (args[0] === 'worktree' && args[1] === 'repair' && repairs) {
      for (const path of args.slice(3)) {
        const index = records.findIndex(
          (link) => link.replace(/^\/mnt\/c/, 'C:').replaceAll('/', '\\') === `${path}\\.git`
        )
        records[index] = `${path.replaceAll('\\', '/')}/.git`
      }
    }
    return ''
  })
  return {
    records,
    runWindowsGit,
    deps: {
      getProjects: () => [project],
      getRepos: () => [repo],
      runWindowsGit,
      readWorktreeLinks: async () => [...records],
      pathExists: async (path: string) => !path.includes('gone')
    }
  }
}

describe('repairWslDriveProjectWorktrees', () => {
  it('names only live /mnt worktrees to Git for Windows and leaves the rest untouched', async () => {
    const { deps, records, runWindowsGit } = fixture([
      '/mnt/c/src/app-wt/.git',
      '/mnt/c/src/gone/.git',
      '/home/me/inside-distro/.git',
      'C:/src/already-windows/.git'
    ])
    expect(
      await repairWslDriveProjectWorktrees(deps, {
        projectId: 'p1',
        repoId: 'r1'
      })
    ).toEqual({
      outcome: 'repaired',
      repaired: 1,
      left: 2
    })
    expect(runWindowsGit).toHaveBeenCalledWith(
      ['worktree', 'repair', '--', 'C:\\src\\app-wt'],
      'C:\\src\\app'
    )
    expect(records).toEqual([
      'C:/src/app-wt/.git',
      '/mnt/c/src/gone/.git',
      '/home/me/inside-distro/.git',
      'C:/src/already-windows/.git'
    ])
  })

  it('is idempotent: nothing left to fix runs no repair', async () => {
    const { deps, runWindowsGit } = fixture(['C:/src/app-wt/.git'])
    expect(
      await repairWslDriveProjectWorktrees(deps, {
        projectId: 'p1',
        repoId: 'r1'
      })
    ).toEqual({
      outcome: 'repaired',
      repaired: 0,
      left: 0
    })
    expect(runWindowsGit).not.toHaveBeenCalledWith(
      expect.arrayContaining(['repair']),
      expect.anything()
    )
  })

  it('fails when Git leaves the links unchanged, and refuses a repo outside the project', async () => {
    const { deps } = fixture(['/mnt/c/src/app-wt/.git'], { repairs: false })
    expect(
      await repairWslDriveProjectWorktrees(deps, {
        projectId: 'p1',
        repoId: 'r1'
      })
    ).toEqual({
      outcome: 'failed',
      detail: 'links-unchanged'
    })
    expect(
      await repairWslDriveProjectWorktrees(deps, {
        projectId: 'p1',
        repoId: 'other'
      })
    ).toEqual({ outcome: 'failed', detail: 'repo-not-in-project' })
  })
})
