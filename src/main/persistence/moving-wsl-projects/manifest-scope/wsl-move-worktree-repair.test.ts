import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toWindowsWslUncPath, wslUncPathToLinux } from '../../../../shared/file-access/wsl-paths'
import type { Repo } from '../../../../shared/repository/repo-types'
import { collectWslMoveScope } from './wsl-move-scope'
import { findWindowsGitRefusals, windowsGitWorktreeVerdict } from './wsl-move-windows-git-worktrees'
import { repairWslMoveWindowsGitWorktrees } from './wsl-move-worktree-repair'

const DISTRO = 'Ubuntu'

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

/** The fixture's "distro" is a real folder here, so its Linux paths are readable as they are. */
const deps = (overrides: { running?: boolean } = {}) => ({
  isDistroRunning: vi.fn(async () => overrides.running ?? true),
  readablePath: vi.fn((linuxPath: string) => linuxPath),
  runHostGit: vi.fn(async (_distro: string, cwd: string, args: string[]) => {
    try {
      return { ok: true, stdout: git(cwd, ...args) }
    } catch {
      return { ok: false, stdout: '' }
    }
  })
})

const repairCalls = (ports: ReturnType<typeof deps>) =>
  ports.runHostGit.mock.calls.filter(([, , args]) => args[1] === 'repair')

describe('repairWslMoveWindowsGitWorktrees', () => {
  let root: string
  let drive: { letter: string; share: string }
  let target: {
    repoPath: string
    distro: string
    mappedDrives: { letter: string; share: string }[]
  }
  const repo: Repo = {
    id: 'app',
    path: 'W:\\main',
    displayName: 'app',
    badgeColor: '#000',
    addedAt: 0
  }

  const initRepo = (name: string): void => {
    execFileSync('git', ['init', '-q', '-b', 'main', join(root, name)])
    git(
      join(root, name),
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@t',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'init'
    )
  }

  /** What Git for Windows writes through `W:`: both links of a linked worktree as drive paths. */
  const linkAsWindowsGit = (name: string): void => {
    writeFileSync(join(root, name, '.git'), `gitdir: W:/main/.git/worktrees/${name}\n`)
    writeFileSync(join(root, 'main/.git/worktrees', name, 'gitdir'), `W:/${name}/.git\n`)
  }

  const scope = async () =>
    collectWslMoveScope({ repos: [repo], folderWorkspaces: [], projectGroups: [] }, DISTRO, {
      mappedDrives: [drive],
      windowsGitRefusals: await findWindowsGitRefusals([repo], DISTRO, [drive], (share, distro) =>
        windowsGitWorktreeVerdict(wslUncPathToLinux(share, distro) ?? share, distro)
      )
    })

  /** The user removes the stale record themselves (`git worktree remove --force` on Windows). */
  const dropStaleRecord = (): void =>
    rmSync(join(root, 'main/.git/worktrees/gone'), { recursive: true })

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'wsl-worktree-repair-')))
    drive = { letter: 'W', share: toWindowsWslUncPath(root, DISTRO) }
    target = { repoPath: repo.path, distro: DISTRO, mappedDrives: [drive] }
    initRepo('main')
    for (const name of ['wt', 'gone']) {
      git(join(root, 'main'), 'worktree', 'add', '-q', join(root, name))
      linkAsWindowsGit(name)
    }
    // A worktree deleted since: its record stays.
    rmSync(join(root, 'gone'), { recursive: true, force: true })
  })

  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('changes nothing while a stale record remains, then repairs every link once it is gone', async () => {
    expect((await scope()).refused).toEqual([
      { kind: 'repo', id: 'app', reason: 'windows-git-worktrees' }
    ])
    const blocked = deps()
    expect(await repairWslMoveWindowsGitWorktrees(blocked, target)).toEqual({
      outcome: 'blocked',
      createdBy: 'git-for-windows',
      records: [{ path: 'W:/gone', reason: 'missing' }]
    })
    expect(blocked.runHostGit).not.toHaveBeenCalled()
    expect(readFileSync(join(root, 'wt/.git'), 'utf8')).toContain('W:/main')

    dropStaleRecord()
    const ports = deps()
    expect(await repairWslMoveWindowsGitWorktrees(ports, target)).toEqual({
      outcome: 'repaired',
      repaired: 1
    })
    expect(repairCalls(ports)).toEqual([
      [DISTRO, join(root, 'main'), ['worktree', 'repair', '--', join(root, 'wt')]]
    ])
    expect(readFileSync(join(root, 'main/.git/worktrees/wt/gitdir'), 'utf8').trim()).toBe(
      join(root, 'wt/.git')
    )
    expect(readFileSync(join(root, 'wt/.git'), 'utf8').trim()).toBe(
      `gitdir: ${join(root, 'main/.git/worktrees/wt')}`
    )
    expect(await scope()).toEqual({ repoIds: ['app'], folderWorkspaceIds: [], refused: [] })
  })

  it('never names a folder whose .git belongs to another repo’s worktree', async () => {
    dropStaleRecord()
    // Repo B now owns the folder this repo's record still names.
    initRepo('other')
    git(join(root, 'other'), 'worktree', 'add', '-q', join(root, 'taken'))
    const bLink = readFileSync(join(root, 'taken/.git'), 'utf8')
    mkdirSync(join(root, 'main/.git/worktrees/taken'))
    writeFileSync(join(root, 'main/.git/worktrees/taken/gitdir'), 'W:/taken/.git\n')
    const ports = deps()
    expect(await repairWslMoveWindowsGitWorktrees(ports, target)).toEqual({
      outcome: 'blocked',
      createdBy: 'git-for-windows',
      records: [{ path: 'W:/taken', reason: 'other-repo' }]
    })
    expect(ports.runHostGit).not.toHaveBeenCalled()
    expect(readFileSync(join(root, 'taken/.git'), 'utf8')).toBe(bLink)
  })

  // POSIX permission bits only; root reads through them.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'calls a folder it can’t reach unreadable, never gone',
    async () => {
      dropStaleRecord()
      git(join(root, 'main'), 'worktree', 'add', '-q', join(root, 'locked/wt2'))
      writeFileSync(join(root, 'locked/wt2/.git'), 'gitdir: W:/main/.git/worktrees/wt2\n')
      writeFileSync(join(root, 'main/.git/worktrees/wt2/gitdir'), 'W:/locked/wt2/.git\n')
      chmodSync(join(root, 'locked'), 0)
      try {
        const ports = deps()
        expect(await repairWslMoveWindowsGitWorktrees(ports, target)).toEqual({
          outcome: 'blocked',
          createdBy: 'git-for-windows',
          records: [{ path: 'W:/locked/wt2', reason: 'unreadable' }]
        })
        expect(ports.runHostGit).not.toHaveBeenCalled()
      } finally {
        chmodSync(join(root, 'locked'), 0o755)
      }
    }
  )

  it('is idempotent: a second Repair finds nothing to fix and runs no Git', async () => {
    dropStaleRecord()
    await repairWslMoveWindowsGitWorktrees(deps(), target)
    const again = deps()
    expect(await repairWslMoveWindowsGitWorktrees(again, target)).toEqual({
      outcome: 'repaired',
      repaired: 0
    })
    expect(again.runHostGit).not.toHaveBeenCalled()
  })

  it('never reads or runs Git in a stopped distro', async () => {
    const ports = deps({ running: false })
    expect(await repairWslMoveWindowsGitWorktrees(ports, target)).toEqual({
      outcome: 'distro-stopped',
      distro: DISTRO
    })
    expect(ports.readablePath).not.toHaveBeenCalled()
    expect(ports.runHostGit).not.toHaveBeenCalled()
  })

  it('checks the distro again right before Git, and runs none once it stopped', async () => {
    dropStaleRecord()
    const ports = deps()
    ports.isDistroRunning.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    expect(await repairWslMoveWindowsGitWorktrees(ports, target)).toEqual({
      outcome: 'distro-stopped',
      distro: DISTRO
    })
    expect(ports.runHostGit).not.toHaveBeenCalled()
  })

  it('asks for a newer Git when the distro has one older than 2.31, before repairing', async () => {
    dropStaleRecord()
    const ports = deps()
    ports.runHostGit.mockResolvedValue({ ok: true, stdout: 'git version 2.25.1\n' })
    expect(await repairWslMoveWindowsGitWorktrees(ports, target)).toEqual({
      outcome: 'git-too-old',
      distro: DISTRO,
      version: '2.25.1'
    })
    expect(repairCalls(ports)).toEqual([])
    expect(readFileSync(join(root, 'wt/.git'), 'utf8')).toContain('W:/')
  })

  it('reports a failure when Git leaves the links as they were', async () => {
    dropStaleRecord()
    const ports = deps()
    ports.runHostGit.mockResolvedValue({ ok: true, stdout: 'git version 2.43.0' })
    expect(await repairWslMoveWindowsGitWorktrees(ports, target)).toEqual({
      outcome: 'failed',
      detail: 'links-unchanged'
    })
  })
})
