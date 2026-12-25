import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { attachHeadToJjBookmark } from './jj-bookmark-head'

let root: string
let workspace: string

function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    'git',
    ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args],
    { cwd, encoding: 'utf8', stdio: 'pipe' }
  ).trim()
}

function commit(message: string): string {
  git(workspace, 'commit', '--quiet', '--allow-empty', '-m', message)
  return git(workspace, 'rev-parse', 'HEAD')
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-jj-head-')))
  const repo = join(root, 'repo')
  workspace = join(root, 'feat')
  git(root, 'init', '--quiet', '-b', 'main', repo)
  git(repo, 'commit', '--quiet', '--allow-empty', '-m', 'base')
  git(repo, 'worktree', 'add', '--quiet', '--detach', workspace)
  // The on-disk marker of an added jj workspace.
  mkdirSync(join(workspace, '.jj'))
  writeFileSync(join(workspace, '.jj', 'repo'), '../../repo/.jj/repo')
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('attachHeadToJjBookmark', () => {
  it('attaches to the only free bookmark at HEAD without touching files or the index', async () => {
    const head = commit('one')
    git(workspace, 'branch', 'feat')
    writeFileSync(join(workspace, 'draft'), 'unsaved')

    await expect(attachHeadToJjBookmark(workspace, head)).resolves.toBe('refs/heads/feat')

    expect(git(workspace, 'symbolic-ref', 'HEAD')).toBe('refs/heads/feat')
    expect(git(workspace, 'rev-parse', 'feat')).toBe(head)
    expect(git(workspace, 'status', '--porcelain', '--', 'draft')).toBe('?? draft')
  })

  it('gives every concurrent reader the branch', async () => {
    const head = commit('one')
    git(workspace, 'branch', 'feat')

    const refs = await Promise.all(
      Array.from({ length: 8 }, () => attachHeadToJjBookmark(workspace, head))
    )

    expect(new Set(refs)).toEqual(new Set(['refs/heads/feat']))
  })

  it('leaves HEAD alone when the bookmark is ambiguous, trunk, or checked out elsewhere', async () => {
    const base = git(workspace, 'rev-parse', 'HEAD')
    git(join(root, 'repo'), 'checkout', '--quiet', '--detach')
    await expect(attachHeadToJjBookmark(workspace, base)).resolves.toBeNull()

    const head = commit('one')
    git(workspace, 'branch', 'a')
    git(workspace, 'branch', 'b')
    await expect(attachHeadToJjBookmark(workspace, head)).resolves.toBeNull()

    git(workspace, 'branch', '-D', 'b')
    git(workspace, 'worktree', 'add', '--quiet', join(root, 'other'), 'a')
    await expect(attachHeadToJjBookmark(workspace, head)).resolves.toBeNull()
    expect(git(workspace, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('HEAD')
  })

  it('refuses when HEAD moved after it was read', async () => {
    const stale = commit('one')
    git(workspace, 'branch', 'feat')
    const moved = commit('two')

    await expect(attachHeadToJjBookmark(workspace, stale)).resolves.toBeNull()

    expect(git(workspace, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('HEAD')
    expect(git(workspace, 'rev-parse', 'HEAD')).toBe(moved)
  })

  it('leaves a paused rebase detached so its commits do not land on another branch', async () => {
    const head = commit('one')
    git(workspace, 'branch', 'feat')
    mkdirSync(join(git(workspace, 'rev-parse', '--absolute-git-dir'), 'rebase-merge'))

    await expect(attachHeadToJjBookmark(workspace, head)).resolves.toBeNull()
    expect(git(workspace, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('HEAD')
  })
})
