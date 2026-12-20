import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { collectAiReviewDiff } from './ai-review-diff'

let repo: string | undefined
afterEach(() => (repo ? rm(repo, { recursive: true, force: true }) : undefined))

describe('collectAiReviewDiff', () => {
  it('changes a branch review’s live state when a file the reviewer can read changes uncommitted', async () => {
    repo = await mkdtemp(path.join(tmpdir(), 'ai-review-diff-'))
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo })
    git('init', '-q')
    git('symbolic-ref', 'HEAD', 'refs/heads/main')
    await writeFile(path.join(repo, 'helper.ts'), 'export const a = 1\n')
    git('add', '.')
    git('commit', '-qm', 'base')
    git('checkout', '-qb', 'feature')
    await writeFile(path.join(repo, 'feature.ts'), 'export const b = 2\n')
    git('add', '.')
    git('commit', '-qm', 'feature')
    const range = { kind: 'branch', baseRef: 'main' } as const
    const before = await collectAiReviewDiff(repo, range, {})
    await writeFile(path.join(repo, 'helper.ts'), 'export const a = 3\n')
    const after = await collectAiReviewDiff(repo, range, {})
    expect(after.patch).toBe(before.patch)
    expect(after.liveState).not.toBe(before.liveState)
  })

  it('reuses nothing while a hidden file can hold edits, but ignores sparse files absent from disk', async () => {
    repo = await mkdtemp(path.join(tmpdir(), 'ai-review-diff-'))
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo })
    git('init', '-q')
    await writeFile(path.join(repo, 'hidden.ts'), 'export const a = 1\n')
    await writeFile(path.join(repo, 'sparse.ts'), 'export const s = 1\n')
    git('add', '.')
    git('commit', '-qm', 'base')
    await writeFile(path.join(repo, 'change.ts'), 'export const c = 1\n')
    git('update-index', '--skip-worktree', 'sparse.ts')
    await rm(path.join(repo, 'sparse.ts'))
    const range = { kind: 'uncommitted' } as const
    const sparse = await collectAiReviewDiff(repo, range, {})
    expect((await collectAiReviewDiff(repo, range, {})).liveState).toBe(sparse.liveState)
    git('update-index', '--assume-unchanged', 'hidden.ts')
    const before = await collectAiReviewDiff(repo, range, {})
    await writeFile(path.join(repo, 'hidden.ts'), 'export const a = 2\n')
    const after = await collectAiReviewDiff(repo, range, {})
    expect(after.patch).toBe(before.patch)
    expect(after.liveState).not.toBe(before.liveState)
  })

  it('reuses nothing while a submodule has content its ignore setting hides from the patch', async () => {
    repo = await mkdtemp(path.join(tmpdir(), 'ai-review-diff-'))
    const inner = path.join(repo, 'inner')
    const outer = path.join(repo, 'outer')
    const git = (cwd: string, ...args: string[]) =>
      execFileSync(
        'git',
        ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'protocol.file.allow=always', ...args],
        { cwd }
      )
    for (const dir of [inner, outer]) {
      await mkdir(dir)
      git(dir, 'init', '-q')
      await writeFile(path.join(dir, 'a.ts'), 'export const a = 1\n')
      git(dir, 'add', '.')
      git(dir, 'commit', '-qm', 'base')
    }
    git(outer, 'submodule', 'add', '-q', inner, 'sub')
    git(outer, 'commit', '-qm', 'sub')
    git(outer, 'config', 'diff.ignoreSubmodules', 'dirty')
    await writeFile(path.join(outer, 'a.ts'), 'export const a = 2\n')
    await writeFile(path.join(outer, 'sub', 'a.ts'), 'export const a = 3\n')
    const range = { kind: 'uncommitted' } as const
    const before = await collectAiReviewDiff(outer, range, {})
    await writeFile(path.join(outer, 'sub', 'a.ts'), 'export const a = 4\n')
    const after = await collectAiReviewDiff(outer, range, {})
    expect(after.patch).toBe(before.patch)
    expect(after.liveState).not.toBe(before.liveState)
  })
})
