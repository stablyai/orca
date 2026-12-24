// A repo added by its share path (`\\wsl.localhost\…`, the usual way) whose worktrees Git for
// Windows made has `//wsl.localhost/…` links the host's Git can't follow. The move must refuse it
// until Repair, and must not read the share while the distro is stopped.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toWindowsWslUncPath, wslUncPathToLinux } from '../../../../shared/file-access/wsl-paths'
import type { Repo } from '../../../../shared/repository/repo-types'
import { readWslMoveSourceDrives } from '../execution/wsl-move-driver-source-drives'
import { collectWslMoveScope } from './wsl-move-scope'
import { windowsGitWorktreeVerdict } from './wsl-move-windows-git-worktrees'
import { repairWslMoveWindowsGitWorktrees } from './wsl-move-worktree-repair'

const DISTRO = 'Ubuntu'

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

describe('a share-path repo with Git-for-Windows worktrees', () => {
  let root: string
  let repo: Repo
  const unc = (linuxPath: string): string => `//wsl.localhost/${DISTRO}${linuxPath}`
  // This process reads the fixture's "distro" directly; the verdict gets the share path.
  const verdict = vi.fn((share: string, distro: string) =>
    windowsGitWorktreeVerdict(wslUncPathToLinux(share, distro) ?? share, distro)
  )

  const scopeWith = async (running: boolean) => {
    const catalog = {
      repos: [repo],
      folderWorkspaces: [],
      projectGroups: [],
      workspaceSession: { tabsByWorktree: {} }
    }
    const drives = await readWslMoveSourceDrives(
      { windowsGitVerdict: verdict, isDistroRunning: async () => running },
      catalog,
      { distro: DISTRO }
    )
    return collectWslMoveScope(catalog, DISTRO, drives)
  }

  beforeEach(() => {
    verdict.mockClear()
    root = realpathSync(mkdtempSync(join(tmpdir(), 'wsl-unc-worktrees-')))
    const main = join(root, 'main')
    execFileSync('git', ['init', '-q', '-b', 'main', main])
    git(
      main,
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@t',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'i'
    )
    git(main, 'worktree', 'add', '-q', join(root, 'wt'))
    // What Git for Windows writes for a repo opened at `\\wsl.localhost\Ubuntu\…`.
    writeFileSync(join(root, 'wt/.git'), `gitdir: ${unc(join(main, '.git/worktrees/wt'))}\n`)
    writeFileSync(join(main, '.git/worktrees/wt/gitdir'), `${unc(join(root, 'wt/.git'))}\n`)
    repo = {
      id: 'app',
      path: toWindowsWslUncPath(main, DISTRO),
      displayName: 'app',
      badgeColor: '#000',
      addedAt: 0
    }
  })

  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('is refused until Repair, then moves', async () => {
    expect((await scopeWith(true)).refused).toEqual([
      { kind: 'repo', id: 'app', reason: 'windows-git-worktrees' }
    ])
    const result = await repairWslMoveWindowsGitWorktrees(
      {
        isDistroRunning: async () => true,
        readablePath: (linuxPath) => linuxPath,
        runHostGit: async (_distro, cwd, args) => ({ ok: true, stdout: git(cwd, ...args) })
      },
      { repoPath: repo.path, distro: DISTRO, mappedDrives: [] }
    )
    expect(result).toEqual({ outcome: 'repaired', repaired: 1 })
    expect(readFileSync(join(root, 'wt/.git'), 'utf8').trim()).toBe(
      `gitdir: ${join(root, 'main/.git/worktrees/wt')}`
    )
    expect(await scopeWith(true)).toEqual({ repoIds: ['app'], folderWorkspaceIds: [], refused: [] })
  })

  it('reads nothing through the share of a stopped distro, and keeps the repo here', async () => {
    expect((await scopeWith(false)).refused).toEqual([
      { kind: 'repo', id: 'app', reason: 'git-unreadable' }
    ])
    expect(verdict).not.toHaveBeenCalled()
  })
})
