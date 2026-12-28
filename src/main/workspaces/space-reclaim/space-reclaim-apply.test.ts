import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { applySpaceReclaimPlan } from './space-reclaim-apply'
import type { SpaceReclaimPlan, SpaceReclaimRemoval } from './space-reclaim-plan'

const temps: string[] = []

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' })
}

/** A clone of a bare origin with one pushed commit and a linked worktree on a pushed branch. */
function setup(): { repo: string; worktree: string } {
  const root = mkdtempSync(join(tmpdir(), 'space-reclaim-'))
  temps.push(root)
  const origin = join(root, 'origin.git')
  const repo = join(root, 'repo')
  git(root, 'init', '--bare', '-q', origin)
  git(root, 'clone', '-q', origin, repo)
  git(repo, 'config', 'user.email', 'test@example.com')
  git(repo, 'config', 'user.name', 'Test')
  git(repo, 'config', 'commit.gpgsign', 'false')
  writeFileSync(join(repo, 'a.txt'), 'a')
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'init')
  git(repo, 'push', '-q', 'origin', 'HEAD:refs/heads/main')
  const worktree = join(root, 'wt')
  git(repo, 'worktree', 'add', '-q', '-b', 'topic', worktree)
  git(worktree, 'push', '-q', 'origin', 'topic')
  return { repo, worktree }
}

function plan(removal: SpaceReclaimRemoval): SpaceReclaimPlan {
  return {
    candidate: {
      id: 'x',
      group: 'unmanaged-worktree',
      reason: 'not-managed-clean-pushed',
      action: 'remove-unmanaged',
      path: 'x',
      displayName: 'x',
      sizeBytes: 1,
      idleDays: 9
    },
    removal
  }
}

afterEach(() => {
  for (const path of temps.splice(0)) {
    rmSync(path, { recursive: true, force: true })
  }
})

describe('applySpaceReclaimPlan', () => {
  it('refuses a worktree that gained uncommitted changes after the scan', async () => {
    const { repo, worktree } = setup()
    writeFileSync(join(worktree, 'new.txt'), 'work in progress')
    const result = await applySpaceReclaimPlan(
      plan({ kind: 'git-worktree', worktreePath: worktree, gitCwd: repo })
    )
    expect(result).toMatchObject({ ok: false, reason: 'has-work' })
    expect(existsSync(join(worktree, 'new.txt'))).toBe(true)
  })

  it('refuses a worktree with commits no remote has', async () => {
    const { worktree } = setup()
    writeFileSync(join(worktree, 'b.txt'), 'b')
    git(worktree, 'add', '.')
    git(
      worktree,
      '-c',
      'user.email=t@example.com',
      '-c',
      'user.name=T',
      'commit',
      '-q',
      '-m',
      'local'
    )
    const result = await applySpaceReclaimPlan(
      plan({ kind: 'git-worktree', worktreePath: worktree, gitCwd: worktree })
    )
    expect(result).toMatchObject({ ok: false, reason: 'has-work' })
    expect(existsSync(worktree)).toBe(true)
  })

  it('refuses a clone that linked worktrees still use, even clean and pushed ones', async () => {
    const { repo, worktree } = setup()
    expect(
      await applySpaceReclaimPlan(
        plan({ kind: 'clone', path: repo, root: dirname(repo), idleDays: 0 })
      )
    ).toMatchObject({ ok: false, reason: 'has-work' })
    expect(existsSync(join(repo, '.git'))).toBe(true)
    expect(existsSync(worktree)).toBe(true)
  })

  it('refuses a clone whose other branch or stash holds unpushed work', async () => {
    const { repo, worktree } = setup()
    git(repo, 'worktree', 'remove', worktree)
    git(repo, 'checkout', '-q', '-b', 'side')
    writeFileSync(join(repo, 'c.txt'), 'c')
    git(repo, 'add', '.')
    git(repo, 'commit', '-q', '-m', 'side work')
    git(repo, 'checkout', '-q', '-')
    expect(
      await applySpaceReclaimPlan(
        plan({ kind: 'clone', path: repo, root: dirname(repo), idleDays: 0 })
      )
    ).toMatchObject({
      ok: false,
      reason: 'has-work'
    })
    expect(existsSync(join(repo, '.git'))).toBe(true)
  })

  it('removes a clean, pushed worktree and keeps its branch', async () => {
    const { repo, worktree } = setup()
    const result = await applySpaceReclaimPlan(
      plan({ kind: 'git-worktree', worktreePath: worktree, gitCwd: worktree })
    )
    expect(result).toEqual({ ok: true, freedBytes: 1 })
    expect(existsSync(worktree)).toBe(false)
    execFileSync('git', ['rev-parse', '--verify', 'refs/heads/topic'], { cwd: repo })
  })

  it('never deletes through a symlink out of the allowed root', async () => {
    const root = mkdtempSync(join(tmpdir(), 'space-reclaim-root-'))
    const outside = mkdtempSync(join(tmpdir(), 'space-reclaim-outside-'))
    temps.push(root, outside)
    writeFileSync(join(outside, 'precious.txt'), 'keep')
    const old = new Date('2020-01-01T00:00:00Z')
    symlinkSync(outside, join(root, 'link'))
    // A real folder under a linked parent resolves outside the root too.
    mkdirSync(join(outside, 'inner'))
    utimesSync(join(outside, 'inner'), old, old)
    for (const path of [join(root, 'link'), join(root, 'link', 'inner')]) {
      const result = await applySpaceReclaimPlan(plan({ kind: 'folder', path, root, idleDays: 7 }))
      expect(result.ok).toBe(false)
    }
    expect(existsSync(join(outside, 'precious.txt'))).toBe(true)
    expect(existsSync(join(outside, 'inner'))).toBe(true)
  })

  it('refuses a folder that changed within the idle window since the scan', async () => {
    const root = mkdtempSync(join(tmpdir(), 'space-reclaim-root-'))
    temps.push(root)
    mkdirSync(join(root, 'fresh'))
    const result = await applySpaceReclaimPlan(
      plan({ kind: 'folder', path: join(root, 'fresh'), root, idleDays: 7 })
    )
    expect(result.ok).toBe(false)
    expect(existsSync(join(root, 'fresh'))).toBe(true)
  })

  it('never deletes a folder that holds a checkout', async () => {
    const root = mkdtempSync(join(tmpdir(), 'space-reclaim-root-'))
    temps.push(root)
    const project = join(root, 'project')
    mkdirSync(join(project, 'checkout', '.git'), { recursive: true })
    writeFileSync(join(project, 'checkout', 'wip.txt'), 'unsaved')
    const old = new Date('2020-01-01T00:00:00Z')
    utimesSync(project, old, old)
    const result = await applySpaceReclaimPlan(
      plan({ kind: 'folder', path: project, root, idleDays: 7 })
    )
    expect(result.ok).toBe(false)
    expect(existsSync(join(project, 'checkout', 'wip.txt'))).toBe(true)
  })

  it('never runs a clean filter a checkout it does not manage configures', async () => {
    const { repo, worktree } = setup()
    const marker = join(dirname(repo), 'filter-ran')
    // A driver name with "=" and one set only in the worktree's own config.
    writeFileSync(join(worktree, '.gitattributes'), '*.txt filter=p=q.x\n*.md filter=wt\n')
    git(repo, 'config', 'filter.p=q.x.clean', `touch ${marker}; cat`)
    git(repo, 'config', 'extensions.worktreeConfig', 'true')
    git(worktree, 'config', '--worktree', 'filter.wt.clean', `touch ${marker}; cat`)
    writeFileSync(join(worktree, 'a.txt'), 'b')
    writeFileSync(join(worktree, 'b.md'), 'b')
    await applySpaceReclaimPlan(
      plan({ kind: 'git-worktree', worktreePath: worktree, gitCwd: repo })
    )
    expect(existsSync(marker)).toBe(false)
  })
})
