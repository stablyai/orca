import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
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
    git('init', '-q', '-b', 'main')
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
})
