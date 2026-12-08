import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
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
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  })

/** The fixture's "distro" is a real folder here, so its Linux paths are readable as they are. */
const deps = (overrides: { running?: boolean } = {}) => ({
  isDistroRunning: vi.fn(async () => overrides.running ?? true),
  readablePath: (linuxPath: string) => linuxPath,
  runHostGit: vi.fn(async (_distro: string, cwd: string, args: string[]) => {
    try {
      git(cwd, ...args)
      return true
    } catch {
      return false
    }
  })
})

describe('repairWslMoveWindowsGitWorktrees', () => {
  let root: string
  let drive: { letter: string; share: string }
  const repo: Repo = {
    id: 'app',
    path: 'W:\\main',
    displayName: 'app',
    badgeColor: '#000',
    addedAt: 0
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

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'wsl-worktree-repair-')))
    drive = { letter: 'W', share: toWindowsWslUncPath(root, DISTRO) }
    execFileSync('git', ['init', '-q', '-b', 'main', join(root, 'main')])
    git(
      join(root, 'main'),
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
    for (const name of ['wt', 'gone']) {
      git(join(root, 'main'), 'worktree', 'add', '-q', join(root, name))
      linkAsWindowsGit(name)
    }
    // A worktree deleted since: its record stays, and Repair must not delete it.
    rmSync(join(root, 'gone'), { recursive: true, force: true })
  })

  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('rewrites Windows links to Linux paths, keeps a stale record, and the scope then admits the repo', async () => {
    expect((await scope()).refused).toEqual([
      { kind: 'repo', id: 'app', reason: 'windows-git-worktrees' }
    ])
    const ports = deps()
    const target = {
      repoPath: repo.path,
      distro: DISTRO,
      mappedDrives: [drive]
    }
    expect(await repairWslMoveWindowsGitWorktrees(ports, target)).toEqual({
      outcome: 'repaired',
      repaired: 1,
      left: 1
    })
    // Only the live worktree is named; the stale one is never passed to Git.
    expect(ports.runHostGit).toHaveBeenCalledWith(DISTRO, join(root, 'main'), [
      'worktree',
      'repair',
      '--',
      join(root, 'wt')
    ])
    expect(readFileSync(join(root, 'main/.git/worktrees/wt/gitdir'), 'utf8').trim()).toBe(
      join(root, 'wt/.git')
    )
    expect(readFileSync(join(root, 'wt/.git'), 'utf8').trim()).toBe(
      `gitdir: ${join(root, 'main/.git/worktrees/wt')}`
    )
    expect(existsSync(join(root, 'main/.git/worktrees/gone/gitdir'))).toBe(true)
    // The stale record still blocks; once the user prunes it, the repo moves.
    expect((await scope()).repoIds).toEqual([])
    rmSync(join(root, 'main/.git/worktrees/gone'), { recursive: true })
    expect(await scope()).toEqual({
      repoIds: ['app'],
      folderWorkspaceIds: [],
      refused: []
    })
  })

  it('is idempotent: a second Repair finds nothing to fix and runs no Git', async () => {
    const target = {
      repoPath: repo.path,
      distro: DISTRO,
      mappedDrives: [drive]
    }
    await repairWslMoveWindowsGitWorktrees(deps(), target)
    const again = deps()
    expect(await repairWslMoveWindowsGitWorktrees(again, target)).toEqual({
      outcome: 'repaired',
      repaired: 0,
      left: 1
    })
    expect(again.runHostGit).not.toHaveBeenCalled()
  })

  it('never reads or runs Git in a stopped distro', async () => {
    const ports = deps({ running: false })
    ports.readablePath = vi.fn((path: string) => path)
    const target = {
      repoPath: repo.path,
      distro: DISTRO,
      mappedDrives: [drive]
    }
    expect(await repairWslMoveWindowsGitWorktrees(ports, target)).toEqual({
      outcome: 'distro-stopped',
      distro: DISTRO
    })
    expect(ports.readablePath).not.toHaveBeenCalled()
    expect(ports.runHostGit).not.toHaveBeenCalled()
  })

  it('reports a failure when Git leaves the links as they were', async () => {
    const ports = deps()
    ports.runHostGit.mockResolvedValue(true)
    const target = {
      repoPath: repo.path,
      distro: DISTRO,
      mappedDrives: [drive]
    }
    expect(await repairWslMoveWindowsGitWorktrees(ports, target)).toEqual({
      outcome: 'failed',
      detail: 'links-unchanged'
    })
  })
})
