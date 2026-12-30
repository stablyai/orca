import type * as ProcessHost from '@orca/process-host'
import { describe, expect, it, vi } from 'vitest'
import { repairWorktreesAsDistroMounts } from './wsl-drive-converted-worktree-links'
import { repairWslDriveProjectWorktrees } from './wsl-drive-project-worktree-repair'
import { windowsDrivePathOf } from './wsl-drive-unc-mounts'
import { parseWindowsDriveMountInfoWithNested } from './wsl-guest-drive-mountinfo'

const wsl = vi.hoisted(() => ({ state: 'stopped', launch: vi.fn() }))
vi.mock('../discovery/wsl-background-distro-gate', () => ({
  readWslDistroRunningState: async () => wsl.state
}))
vi.mock('@orca/process-host', async (importOriginal) => ({
  ...(await importOriginal<typeof ProcessHost>()),
  runProcess: wsl.launch
}))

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
      .replace(/^(\/mnt)?\/c\//, 'C:/')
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

  it('changes nothing when any record is stale or another repo’s folder', async () => {
    const { deps, records, runWindowsGit } = fixture([
      live('wt-a'),
      { id: 'gone', link: '/mnt/c/src/gone/.git' },
      // The folder now holds repo B's worktree; repairing it would re-point B's `.git` here.
      { id: 'taken', link: '/mnt/c/src/taken/.git', gitFile: '/mnt/c/src/other/.git/worktrees/x' }
    ])
    expect(await repairWslDriveProjectWorktrees(deps, request)).toEqual({
      outcome: 'blocked',
      createdBy: 'wsl-git',
      records: [
        { path: '/mnt/c/src/gone', reason: 'missing' },
        { path: '/mnt/c/src/taken', reason: 'other-repo' }
      ]
    })
    expect(repairCalls(runWindowsGit)).toEqual([])
    expect(records[0].link).toBe('/mnt/c/src/wt-a/.git')
  })

  it('repairs those on a drive and never touches the link of one inside the distro', async () => {
    const inside = { id: 'inside', link: '/home/me/inside/.git' }
    const { deps, records, runWindowsGit } = fixture([inside, live('wt-a')])
    expect(await repairWslDriveProjectWorktrees(deps, request)).toEqual({
      outcome: 'repaired',
      repaired: 1,
      skipped: ['/home/me/inside']
    })
    expect(repairCalls(runWindowsGit)).toEqual([
      [['worktree', 'repair', '--', 'C:\\src\\wt-a'], 'C:\\src\\app']
    ])
    expect(records.map((record) => record.link)).toEqual([
      '/home/me/inside/.git',
      'C:/src/wt-a/.git'
    ])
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

  // Only the distro knows its mount root; a guessed one would point Git at another folder.
  it('goes by where the distro mounts its drives, not by /mnt', async () => {
    const mounts = parseWindowsDriveMountInfoWithNested(
      '80 60 0:30 / /c rw,noatime - 9p C:\\134 rw,aname=drvfs;path=C:\\;uid=1000'
    )
    const { deps, records, runWindowsGit } = fixture([
      { id: 'own', link: '/mnt/c/src/own/.git', gitFile: '../app/.git/worktrees/own' },
      { id: 'wt', link: '/c/src/wt/.git', gitFile: '/c/src/app/.git/worktrees/wt' }
    ])
    expect(
      await repairWslDriveProjectWorktrees(
        { ...deps, drivePathOf: (path) => windowsDrivePathOf(path, mounts) },
        request
      )
    ).toEqual({ outcome: 'repaired', repaired: 1, skipped: ['/mnt/c/src/own'] })
    expect(repairCalls(runWindowsGit)).toEqual([
      [['worktree', 'repair', '--', 'C:\\src\\wt'], 'C:\\src\\app']
    ])
    expect(records.map((record) => record.link)).toEqual(['/mnt/c/src/own/.git', 'C:/src/wt/.git'])
  })

  // A stopped distro can't say where it mounts drives; only the folder's own link proves the guess.
  it('trusts /mnt unasked only for a folder that points back at the same record', async () => {
    const { deps, records, runWindowsGit } = fixture([
      // The distro mounts drives at /c, so /mnt/c/src/own is a folder of its own.
      { id: 'own', link: '/mnt/c/src/own/.git', gitFile: '/c/src/app/.git/worktrees/own' }
    ])
    expect(await repairWslDriveProjectWorktrees(deps, request)).toEqual({
      outcome: 'blocked',
      createdBy: 'wsl-git',
      records: [{ path: '/mnt/c/src/own', reason: 'other-repo' }]
    })
    expect(repairCalls(runWindowsGit)).toEqual([])
    expect(records[0].link).toBe('/mnt/c/src/own/.git')
  })

  it('repairs one from before the distro moved its drives, proven by its own link only', async () => {
    const { deps, records, runWindowsGit } = fixture([
      live('wt-a'),
      { id: 'own', link: '/mnt/c/src/own/.git', gitFile: '../app/.git/worktrees/own' },
      { id: 'taken', link: '/mnt/c/src/taken/.git', gitFile: '/mnt/c/src/other/.git/worktrees/x' }
    ])
    for (const mounts of [[], [{ mountPoint: '/c', windowsRoot: 'C:\\' }]]) {
      records[0].link = '/mnt/c/src/wt-a/.git'
      expect(
        await repairWslDriveProjectWorktrees(
          {
            ...deps,
            drivePathOf: (path) => windowsDrivePathOf(path, mounts),
            askDistroFolder: async () => 'not-own'
          },
          request
        )
      ).toEqual({
        outcome: 'repaired',
        repaired: 1,
        skipped: ['/mnt/c/src/own', '/mnt/c/src/taken']
      })
    }
    expect(repairCalls(runWindowsGit).map(([args]) => args.slice(3))).toEqual([
      ['C:\\src\\wt-a'],
      ['C:\\src\\wt-a']
    ])
  })

  // Its drives are mounted elsewhere, or this one isn't mounted and its path was worked out.
  it.each([null, 'C:\\src\\wt-a'])(
    'leaves the record of a folder the distro has itself, whatever an old drive folder says (%s)',
    async (drivePath) => {
      const { deps, records, runWindowsGit } = fixture([live('wt-a')])
      expect(
        await repairWslDriveProjectWorktrees(
          { ...deps, drivePathOf: () => drivePath, askDistroFolder: async () => 'own' },
          request
        )
      ).toEqual({ outcome: 'repaired', repaired: 0, skipped: ['/mnt/c/src/wt-a'] })
      expect(repairCalls(runWindowsGit)).toEqual([])
      expect(records[0].link).toBe('/mnt/c/src/wt-a/.git')
    }
  )

  it.each([null, 'C:\\src\\wt-a'])(
    'changes nothing when the distro can’t place one, and never calls it the distro’s own (%s)',
    async (drivePath) => {
      const { deps, records, runWindowsGit } = fixture([live('wt-a')])
      expect(
        await repairWslDriveProjectWorktrees(
          { ...deps, drivePathOf: () => drivePath, askDistroFolder: async () => 'unknown' },
          request
        )
      ).toEqual({
        outcome: 'blocked',
        createdBy: 'wsl-git',
        records: [{ path: '/mnt/c/src/wt-a', reason: 'unreadable' }]
      })
      expect(repairCalls(runWindowsGit)).toEqual([])
      expect(records[0].link).toBe('/mnt/c/src/wt-a/.git')
    }
  )

  // The distro may have its own folder there; the drive's may be an old copy that names the record.
  it.each([
    ['stopped', { outcome: 'distro-stopped', distro: 'Ubuntu' }],
    ['unverifiable', { outcome: 'failed', detail: 'distro-unverifiable' }]
  ])('changes no record and starts nothing while the distro is %s', async (state, result) => {
    wsl.state = state
    const { deps, records, runWindowsGit } = fixture([live('wt-a')])
    expect(await repairWorktreesAsDistroMounts(deps, request, 'Ubuntu')).toEqual(result)
    expect(repairCalls(runWindowsGit)).toEqual([])
    expect(records[0].link).toBe('/mnt/c/src/wt-a/.git')
    expect(wsl.launch).not.toHaveBeenCalled()
  })
})
