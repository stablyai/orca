import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { detectConflictOperation } from './git-conflict-operation'
import { continueRebase } from './rebase-continue'
import * as rebaseIndex from './rebase-index-observation'
import { createConflictingRebaseRepo } from './rebase-real-git.test-fixture'
describe('continueRebase against real git', () => {
  const tempPaths: string[] = []

  afterEach(() => {
    for (const path of tempPaths.splice(0)) {
      rmSync(path, { recursive: true, force: true })
    }
  })

  const createFeatureBehindConflictingMain = () => createConflictingRebaseRepo(tempPaths)

  async function stopToken(repoPath: string) {
    const inspected = await continueRebase(repoPath, 'inspect')
    expect(inspected.outcome).toBe('inspected')
    return inspected.stop
  }

  it('reports a rebase that finishes between inspection reads as no longer active', async () => {
    const { repoPath, git, write } = createFeatureBehindConflictingMain()
    expect(() => git('rebase', 'main')).toThrow()
    expect(() => git('rebase', '--skip')).toThrow()
    write('b.txt', 'resolved b\n')
    git('add', 'b.txt')

    const readIndex = rebaseIndex.readRebaseIndexObservation
    const spy = vi.spyOn(rebaseIndex, 'readRebaseIndexObservation')
    spy.mockImplementationOnce(async (...args) => {
      const index = await readIndex(...args)
      git('rebase', '--continue')
      return index
    })
    try {
      await expect(continueRebase(repoPath, 'inspect')).resolves.toEqual({
        outcome: 'not_rebasing'
      })
    } finally {
      spy.mockRestore()
    }
  })

  it('continues only the inspected stop, reporting a later conflict and then completion', async () => {
    const { repoPath, git, write } = createFeatureBehindConflictingMain()
    expect(() => git('rebase', 'main')).toThrow()
    await expect(continueRebase(repoPath, 'inspect')).resolves.toMatchObject({
      outcome: 'inspected',
      branch: 'feature'
    })

    write('a.txt', 'resolved a\n')
    git('add', 'a.txt')
    const first = await continueRebase(repoPath, 'continue', {
      expected: await stopToken(repoPath)
    })
    expect(first.outcome).toBe('conflicted')
    expect(git('diff', '--name-only', '--diff-filter=U')).toBe('b.txt\n')

    write('b.txt', 'resolved b\n')
    git('add', 'b.txt')
    await expect(
      continueRebase(repoPath, 'continue', { expected: first.stop })
    ).resolves.toMatchObject({ outcome: 'completed', branch: 'feature' })
    await expect(detectConflictOperation(repoPath)).resolves.toBe('unknown')
    expect(git('log', '-1', '--format=%s').trim()).toBe('feature b')
  })

  it('refuses a Continue without a token or with one from an earlier stop', async () => {
    const { repoPath, git, write } = createFeatureBehindConflictingMain()
    expect(() => git('rebase', 'main')).toThrow()
    const firstStop = await stopToken(repoPath)
    await expect(continueRebase(repoPath, 'continue')).resolves.toMatchObject({ outcome: 'stale' })

    write('a.txt', 'resolved a\n')
    git('add', 'a.txt')
    await continueRebase(repoPath, 'continue', { expected: firstStop })
    write('b.txt', 'resolved b\n')
    git('add', 'b.txt')

    // A delayed retry of the first click must not finish the second stop.
    await expect(
      continueRebase(repoPath, 'continue', { expected: firstStop })
    ).resolves.toMatchObject({ outcome: 'stale' })
    await expect(detectConflictOperation(repoPath)).resolves.toBe('rebase')
  })

  it('refuses a token from before an identical abort and restart', async () => {
    const { repoPath, git, write } = createFeatureBehindConflictingMain()
    expect(() => git('rebase', 'main')).toThrow()
    const beforeRestart = await stopToken(repoPath)
    git('rebase', '--abort')
    expect(() => git('rebase', 'main')).toThrow()
    write('a.txt', 'resolved a\n')
    git('add', 'a.txt')

    await expect(
      continueRebase(repoPath, 'continue', { expected: beforeRestart })
    ).resolves.toMatchObject({ outcome: 'stale' })
    expect(git('diff', '--name-only', '--cached')).toBe('a.txt\n')
  })

  it('keeps the rebase paused and reports git’s refusal for an unstaged resolution', async () => {
    const { repoPath, git, write } = createFeatureBehindConflictingMain()
    expect(() => git('rebase', 'main')).toThrow()
    write('a.txt', 'resolved a\n')

    const result = await continueRebase(repoPath, 'continue', {
      expected: await stopToken(repoPath)
    })
    expect(result.outcome).toBe('failed')
    expect(result.message).toBeTruthy()
    await expect(detectConflictOperation(repoPath)).resolves.toBe('rebase')
  })

  it('does not report a paused git am as a rebase', async () => {
    const { repoPath, git } = createFeatureBehindConflictingMain()
    // am stops in rebase-apply too; Git then refuses rebase --continue and --abort.
    writeFileSync(
      join(repoPath, '.git', 'a.patch'),
      git('format-patch', '-1', '--stdout', 'HEAD~1')
    )
    git('checkout', '--quiet', 'main')
    expect(() => git('am', '-3', join(repoPath, '.git', 'a.patch'))).toThrow()

    await expect(detectConflictOperation(repoPath)).resolves.toBe('unknown')
  })

  it('flags an autostash that could not reapply after the rebase completes', async () => {
    const { repoPath, git, write } = createFeatureBehindConflictingMain()
    write('c.txt', 'uncommitted c\n')
    expect(() => git('rebase', '--autostash', 'main')).toThrow()
    write('a.txt', 'resolved a\n')
    git('add', 'a.txt')
    const first = await continueRebase(repoPath, 'continue', {
      expected: await stopToken(repoPath)
    })
    write('b.txt', 'resolved b\n')
    git('add', 'b.txt')

    await expect(
      continueRebase(repoPath, 'continue', { expected: first.stop })
    ).resolves.toMatchObject({ outcome: 'completed_autostash_conflict' })
    expect(git('stash', 'list')).toContain('autostash')
  })
})
