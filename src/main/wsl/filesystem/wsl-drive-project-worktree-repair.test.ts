import { describe, expect, it, vi } from 'vitest'
import { repairWslDriveProjectWorktrees } from './wsl-drive-project-worktree-repair'

const repo = { id: 'r1', path: 'C:\\src\\app' }
const project = { id: 'p1', sourceRepoIds: ['r1'] }
const ADMIN = 'C:\\src\\app\\.git\\worktrees'

type Worktree = {
  id: string
  /** The record's link, as WSL Git wrote it. */
  link: string
  /** The folder's `.git` link; undefined when the folder is gone. */
  gitFile?: string
  /** The folder may exist, but reading it fails (permissions, a drive error). */
  unreadable?: true
}

/**
 * Git for Windows can't run here, so this stands in for its records and folders: `worktree
 * repair` rewrites each named worktree's record to its drive path, as Git for Windows would, and
 * touches nothing else.
 */
function fixture(worktrees: Worktree[], options: { gitVersion?: string; repairs?: boolean } = {}) {
  const records = worktrees.map(({ id, link }) => ({ entry: `${ADMIN}\\${id}`, link }))
  const drivePath = (link: string): string =>
    link
      .replace(/^\/mnt\/c/, 'C:')
      .replace(/\/\.git$/, '')
      .replaceAll('/', '\\')
  const gitFiles = new Map(
    worktrees.flatMap(({ link, gitFile }) =>
      gitFile === undefined ? [] : [[drivePath(link), gitFile]]
    )
  )
  const unreadable = new Set(worktrees.filter((w) => w.unreadable).map((w) => drivePath(w.link)))
  const runWindowsGit = vi.fn(async (args: string[]) => {
    if (args[0] === '--version') {
      return options.gitVersion ?? 'git version 2.47.1.windows.1'
    }
    if (args[0] === 'rev-parse') {
      return '.git\n'
    }
    if (args[1] === 'repair' && options.repairs !== false) {
      for (const path of args.slice(3)) {
        const record = records.find((entry) =>
          entry.link.endsWith(`${path.slice(2).replaceAll('\\', '/')}/.git`)
        )
        record!.link = `${path.replaceAll('\\', '/')}/.git`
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
      readWorktreeRecords: async () => records.map((record) => ({ ...record })),
      checkFolder: async (dir: string) =>
        unreadable.has(dir)
          ? { state: 'unreadable' as const }
          : gitFiles.has(dir)
            ? { state: 'present' as const, link: gitFiles.get(dir) ?? null }
            : { state: 'missing' as const }
    }
  }
}

const live = (id: string): Worktree => ({
  id,
  link: `/mnt/c/src/${id}/.git`,
  gitFile: `/mnt/c/src/app/.git/worktrees/${id}`
})
const request = { projectId: 'p1', repoId: 'r1' }
const repairCalls = (run: ReturnType<typeof vi.fn>) =>
  run.mock.calls.filter(([args]) => args[1] === 'repair')

describe('repairWslDriveProjectWorktrees', () => {
  it('names every live worktree that points back at this repo to Git for Windows', async () => {
    const { deps, records, runWindowsGit } = fixture([live('wt-a'), live('wt-b')])
    expect(await repairWslDriveProjectWorktrees(deps, request)).toEqual({
      outcome: 'repaired',
      repaired: 2
    })
    expect(repairCalls(runWindowsGit)).toEqual([
      [['worktree', 'repair', '--', 'C:\\src\\wt-a', 'C:\\src\\wt-b'], 'C:\\src\\app']
    ])
    expect(records.map((record) => record.link)).toEqual(['C:/src/wt-a/.git', 'C:/src/wt-b/.git'])
  })

  it('changes nothing when any record is stale, inside the distro, or another repo’s folder', async () => {
    const { deps, records, runWindowsGit } = fixture([
      live('wt-a'),
      { id: 'gone', link: '/mnt/c/src/gone/.git' },
      { id: 'inside', link: '/home/me/inside/.git' },
      // The folder now holds repo B's worktree; repairing it would re-point B's `.git` here.
      { id: 'taken', link: '/mnt/c/src/taken/.git', gitFile: '/mnt/c/src/other/.git/worktrees/x' }
    ])
    expect(await repairWslDriveProjectWorktrees(deps, request)).toEqual({
      outcome: 'blocked',
      createdBy: 'wsl-git',
      records: [
        { path: '/mnt/c/src/gone', reason: 'missing' },
        { path: '/home/me/inside', reason: 'out-of-reach' },
        { path: '/mnt/c/src/taken', reason: 'other-repo' }
      ]
    })
    expect(repairCalls(runWindowsGit)).toEqual([])
    expect(records[0].link).toBe('/mnt/c/src/wt-a/.git')
  })

  it('calls a folder it can’t read unreadable, not gone, and changes nothing', async () => {
    const { deps, runWindowsGit } = fixture([
      live('wt-a'),
      { id: 'locked', link: '/mnt/c/src/locked/.git', unreadable: true }
    ])
    expect(await repairWslDriveProjectWorktrees(deps, request)).toEqual({
      outcome: 'blocked',
      createdBy: 'wsl-git',
      records: [{ path: '/mnt/c/src/locked', reason: 'unreadable' }]
    })
    expect(repairCalls(runWindowsGit)).toEqual([])
  })

  it('is idempotent: nothing left to fix runs no repair', async () => {
    const { deps, runWindowsGit } = fixture([{ id: 'wt', link: 'C:/src/wt/.git' }])
    expect(await repairWslDriveProjectWorktrees(deps, request)).toEqual({
      outcome: 'repaired',
      repaired: 0
    })
    expect(repairCalls(runWindowsGit)).toEqual([])
  })

  it('asks for a newer Git for Windows when it is older than 2.31', async () => {
    const { deps, runWindowsGit } = fixture([live('wt')], {
      gitVersion: 'git version 2.30.2.windows.1'
    })
    expect(await repairWslDriveProjectWorktrees(deps, request)).toEqual({
      outcome: 'git-too-old',
      distro: null,
      version: '2.30.2.windows.1'
    })
    expect(repairCalls(runWindowsGit)).toEqual([])
  })

  it('fails when Git leaves the links unchanged, and refuses a repo outside the project', async () => {
    const { deps } = fixture([live('wt')], { repairs: false })
    expect(await repairWslDriveProjectWorktrees(deps, request)).toEqual({
      outcome: 'failed',
      detail: 'links-unchanged'
    })
    expect(await repairWslDriveProjectWorktrees(deps, { ...request, repoId: 'other' })).toEqual({
      outcome: 'failed',
      detail: 'repo-not-in-project'
    })
  })
})
