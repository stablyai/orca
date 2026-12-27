import { join, win32 } from 'node:path'
import { describe, expect, it } from 'vitest'
import { planDistroMoveDriveLinks } from './distro-worktree-move/distro-worktree-drive-links'
import { repairWslDriveProjectWorktreesForRuntime } from './wsl-drive-converted-worktree-links'
import { windowsDrivePathOf } from './wsl-drive-unc-mounts'
import type { WorktreeLinkIo } from './wsl-drive-unc-worktree-links'

const ADMIN = 'C:\\src\\app\\.git\\worktrees'
const A_RECORD = join(`${ADMIN}\\a`, 'gitdir')
const A_GIT = 'C:\\src\\a\\.git'
const B_RECORD = join(`${ADMIN}\\b`, 'gitdir')
const B_GIT = 'C:\\src\\b\\.git'

function drive(): Map<string, string> {
  return new Map([
    // A: converted to its drive path, a relative `.git` WSL Git still follows.
    [A_RECORD, 'C:/src/a/.git\n'],
    [A_GIT, 'gitdir: ../app/.git/worktrees/a\n'],
    // B: made later by WSL Git.
    [B_RECORD, '/mnt/c/src/b/.git\n'],
    [B_GIT, 'gitdir: /mnt/c/src/app/.git/worktrees/b\n']
  ])
}

function deps(files: Map<string, string>) {
  const io: WorktreeLinkIo = {
    read: async (file) => {
      const text = files.get(file)
      if (text === undefined) {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      }
      return text
    },
    write: async (file, text) => void files.set(file, text),
    driveRootExists: async () => true
  }
  return {
    getProjects: () => [
      {
        id: 'p',
        sourceRepoIds: ['r'],
        localWindowsRuntimePreference: {
          kind: 'wsl' as const,
          distro: 'Ubuntu',
          git: 'windows-host' as const
        }
      }
    ],
    getRepos: () => [{ id: 'r', path: 'C:\\src\\app' }],
    runWindowsGit: async (args: string[]) => {
      if (args[0] === 'worktree') {
        // Git 2.48+ `worktree repair` makes every linked worktree's `.git` absolute.
        files.set(A_GIT, 'gitdir: C:/src/app/.git/worktrees/a\n')
        files.set(B_GIT, 'gitdir: C:/src/app/.git/worktrees/b\n')
        files.set(B_RECORD, 'C:/src/b/.git\n')
        return ''
      }
      return args[0] === '--version' ? 'git version 2.48.1' : '.git'
    },
    readWorktreeRecords: async () => [
      { entry: `${ADMIN}\\a`, link: (files.get(A_RECORD) ?? '').trim() },
      { entry: `${ADMIN}\\b`, link: (files.get(B_RECORD) ?? '').trim() }
    ],
    checkFolder: async (path: string) => ({
      state: 'present' as const,
      link: (files.get(win32.join(path, '.git')) ?? '').replace(/^gitdir:\s*/, '').trim()
    }),
    worktreeLinkIo: io
  }
}

describe('Repair on a project already on Git for Windows', () => {
  it('rewrites only the WSL Git pair, leaving a converted pair byte for byte', async () => {
    const files = drive()
    const before = { record: files.get(A_RECORD), git: files.get(A_GIT) }
    await expect(
      repairWslDriveProjectWorktreesForRuntime(deps(files), { projectId: 'p', repoId: 'r' })
    ).resolves.toEqual({ outcome: 'repaired', repaired: 1 })
    expect({ record: files.get(A_RECORD), git: files.get(A_GIT) }).toEqual(before)
    expect(files.get(B_GIT)).toBe('gitdir: ../app/.git/worktrees/b\n')
    expect(files.get(B_RECORD)).toBe('C:/src/b/.git\n')
  })

  // Git's own repair would make A's relative link absolute, and WSL Git would lose it.
  it('does the same once the project runs on Windows', async () => {
    const files = drive()
    const project = { id: 'p', sourceRepoIds: ['r'] }
    await expect(
      repairWslDriveProjectWorktreesForRuntime(
        { ...deps(files), getProjects: () => [project], isOnWindows: true },
        { projectId: 'p', repoId: 'r' }
      )
    ).resolves.toEqual({ outcome: 'repaired', repaired: 1 })
    expect(files.get(A_GIT)).toBe('gitdir: ../app/.git/worktrees/a\n')
    expect(files.get(B_GIT)).toBe('gitdir: ../app/.git/worktrees/b\n')
  })

  it('repairs what it can on Windows and leaves another repository’s worktree alone', async () => {
    const files = drive()
    files.set(A_RECORD, '/mnt/c/src/a/.git\n')
    files.set(A_GIT, 'gitdir: /mnt/c/src/other/.git/worktrees/a\n')
    const request = { projectId: 'p', repoId: 'r' }
    const notRepaired = [{ path: '/mnt/c/src/a', reason: 'other-repo' }]
    const inWsl = new Map(files)
    await expect(repairWslDriveProjectWorktreesForRuntime(deps(inWsl), request)).resolves.toEqual({
      outcome: 'blocked',
      createdBy: 'wsl-git',
      records: notRepaired
    })
    expect(inWsl).toEqual(files)

    await expect(
      repairWslDriveProjectWorktreesForRuntime({ ...deps(files), isOnWindows: true }, request)
    ).resolves.toEqual({ outcome: 'repaired', repaired: 1, notRepaired })
    expect([files.get(A_RECORD), files.get(A_GIT)]).toEqual([
      '/mnt/c/src/a/.git\n',
      'gitdir: /mnt/c/src/other/.git/worktrees/a\n'
    ])
    expect(files.get(B_RECORD)).toBe('C:/src/b/.git\n')
  })

  it.each([{ isOnWindows: true }, { isOnWindows: false }])(
    'never writes on this computer for a project on another host (%o)',
    async (runtime) => {
      const files = drive()
      const before = new Map(files)
      const remote = {
        ...deps(files),
        ...runtime,
        getProjects: () => [{ id: 'p', sourceRepoIds: ['r'] }],
        getRepos: () => [{ id: 'r', path: 'C:\\src\\app', connectionId: 'ssh-1' }]
      }
      await expect(
        repairWslDriveProjectWorktreesForRuntime(remote, { projectId: 'p', repoId: 'r' })
      ).resolves.toEqual({ outcome: 'failed', detail: 'repo-not-in-project' })
      expect(files).toEqual(before)
    }
  )

  it('repairs a pair on a drive and never touches the link of one inside the distro', async () => {
    const files = drive()
    files.set(A_RECORD, '/home/me/a/.git\n')
    const written: string[] = []
    const repair = deps(files)
    const { write } = repair.worktreeLinkIo
    repair.worktreeLinkIo.write = async (file, text) => {
      written.push(file)
      await write(file, text)
    }
    await expect(
      repairWslDriveProjectWorktreesForRuntime(repair, { projectId: 'p', repoId: 'r' })
    ).resolves.toEqual({ outcome: 'repaired', repaired: 1, skipped: ['/home/me/a'] })
    expect(written.sort()).toEqual([B_GIT, B_RECORD].sort())
    expect(files.get(A_RECORD)).toBe('/home/me/a/.git\n')
  })

  // Only the distro knows its mount root; a guessed one would point Git at another folder.
  it('goes by where the distro mounts its drives, not by /mnt', async () => {
    const files = drive()
    files.set(A_RECORD, '/mnt/c/src/a/.git\n')
    files.set(B_RECORD, '/c/src/b/.git\n')
    files.set(B_GIT, 'gitdir: /c/src/app/.git/worktrees/b\n')
    const drivePathOf = (path: string) =>
      windowsDrivePathOf(path, [{ mountPoint: '/c', windowsRoot: 'C:\\' }])
    await expect(
      repairWslDriveProjectWorktreesForRuntime(
        { ...deps(files), drivePathOf },
        { projectId: 'p', repoId: 'r' }
      )
    ).resolves.toEqual({ outcome: 'repaired', repaired: 1, skipped: ['/mnt/c/src/a'] })
    expect([files.get(A_RECORD), files.get(A_GIT)]).toEqual([
      '/mnt/c/src/a/.git\n',
      'gitdir: ../app/.git/worktrees/a\n'
    ])
    expect([files.get(B_RECORD), files.get(B_GIT)]).toEqual([
      'C:/src/b/.git\n',
      'gitdir: ../app/.git/worktrees/b\n'
    ])
  })

  it('never calls a pair it could not rewrite repaired', async () => {
    const files = drive()
    files.set(A_RECORD, '/mnt/c/src/a/.git\n')
    const locked = deps(files)
    const write = locked.worktreeLinkIo.write
    locked.worktreeLinkIo.write = async (file, text) => {
      if (file === B_GIT) {
        throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' })
      }
      await write(file, text)
    }
    const request = { projectId: 'p', repoId: 'r' }
    await expect(repairWslDriveProjectWorktreesForRuntime(locked, request)).resolves.toEqual({
      outcome: 'repaired',
      repaired: 1,
      remaining: ['/mnt/c/src/b']
    })
    await expect(repairWslDriveProjectWorktreesForRuntime(locked, request)).resolves.toEqual({
      outcome: 'failed',
      detail: 'links-unchanged'
    })
    expect(files.get(B_RECORD)).toBe('/mnt/c/src/b/.git\n')
  })

  it.each([true, false])(
    'names records it cannot read instead of throwing (on Git for Windows: %s)',
    async (converted) => {
      const unreadable = deps(drive())
      const [project] = unreadable.getProjects()
      await expect(
        repairWslDriveProjectWorktreesForRuntime(
          {
            ...unreadable,
            getProjects: () => [
              converted ? project : { id: project.id, sourceRepoIds: project.sourceRepoIds }
            ],
            readWorktreeRecords: async () => {
              throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
            }
          },
          { projectId: 'p', repoId: 'r' }
        )
      ).resolves.toEqual({
        outcome: 'records-unreadable',
        path: 'C:\\src\\app\\.git\\worktrees'
      })
    }
  )

  it('counts one inside the distro as skipped, never as left to repair', async () => {
    const files = drive()
    files.set(A_RECORD, '/home/me/a/.git\n')
    const locked = deps(files)
    locked.readWorktreeRecords = async () => [
      { entry: `${ADMIN}\\a`, link: '/home/me/a/.git' },
      { entry: `${ADMIN}\\b`, link: '/mnt/c/src/b/.git' },
      { entry: `${ADMIN}\\c`, link: '/mnt/c/src/c/.git' }
    ]
    files.set(join(`${ADMIN}\\c`, 'gitdir'), '/mnt/c/src/c/.git\n')
    files.set('C:\\src\\c\\.git', 'gitdir: /mnt/c/src/app/.git/worktrees/c\n')
    const { write } = locked.worktreeLinkIo
    locked.worktreeLinkIo.write = async (file, text) => {
      if (file === B_GIT) {
        throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' })
      }
      await write(file, text)
    }
    const read = locked.readWorktreeRecords
    locked.readWorktreeRecords = async () =>
      (await read()).filter(({ entry, link }) => files.get(join(entry, 'gitdir'))?.trim() === link)
    await expect(
      repairWslDriveProjectWorktreesForRuntime(locked, { projectId: 'p', repoId: 'r' })
    ).resolves.toEqual({
      outcome: 'repaired',
      repaired: 1,
      remaining: ['/mnt/c/src/b'],
      skipped: ['/home/me/a']
    })
  })

  // Repaired before the project leaves WSL Git, they would be lost to it; so the move takes them.
  it('plans those on a drive for the move, without a gone one or those that move', async () => {
    const files = drive()
    const records = [
      { entry: `${ADMIN}\\a`, link: '/home/me/a/.git' },
      { entry: `${ADMIN}\\b`, link: '/mnt/c/src/b/.git' },
      { entry: `${ADMIN}\\gone`, link: '/mnt/c/src/gone/.git' }
    ]
    const { checkFolder, ...rest } = deps(files)
    const plan = (moving: string[]) =>
      planDistroMoveDriveLinks(
        {
          ...rest,
          getRepos: () => [
            { id: 'r', path: 'C:\\src\\app', displayName: 'app', badgeColor: 'blue', addedAt: 0 }
          ],
          readWorktreeRecords: async () => records,
          checkFolder: async (path) =>
            path.endsWith('gone') ? { state: 'missing' } : checkFolder(path)
        },
        'p',
        new Set(moving)
      )
    expect(await plan(['/home/me/a'])).toMatchObject({
      links: [{ record: { to: 'C:/src/b/.git' }, worktree: { to: '../app/.git/worktrees/b' } }],
      paths: ['/mnt/c/src/b'],
      blocked: []
    })
    expect((await plan([])).blocked).toEqual([{ path: '/home/me/a', reason: 'out-of-reach' }])
    expect(files).toEqual(drive())
  })
})
