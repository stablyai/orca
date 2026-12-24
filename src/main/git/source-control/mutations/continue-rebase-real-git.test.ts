import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { completeMerge } from './commit-changes'
import { detectConflictOperation } from './git-conflict-operation'
import { continueRebase } from './rebase-continue'
import { getStatus } from '../status/status-read'
import { recoverSequencer } from '../../worktrees/checkout/commit-actions'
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

  const MESSAGE = '#4123 Keep the query\n\n# Why\n\nIt was lost.\n\n#4099 is related.\n'

  it.each([
    {
      operation: 'rebase',
      start: ['rebase', '--merge', '--onto', 'main', 'feature~1', 'feature'],
      finish: async (repoPath: string): Promise<unknown> =>
        continueRebase(repoPath, 'continue', { expected: await stopToken(repoPath) })
    },
    {
      operation: 'cherry-pick',
      start: ['cherry-pick', 'feature'],
      finish: (repoPath: string) => recoverSequencer(repoPath, 'cherry-pick', 'continue')
    },
    {
      operation: 'merge',
      start: ['merge', '-m', MESSAGE, 'feature'],
      finish: (repoPath: string) => completeMerge(repoPath)
    }
  ])('keeps "#" lines of the commit message in a conflicted $operation', async (scenario) => {
    const { repoPath, git, write } = createFeatureBehindConflictingMain()
    git('commit', '--quiet', '--amend', '-m', MESSAGE)
    git('checkout', '--quiet', 'main')
    expect(() => git(...scenario.start)).toThrow()
    write('a.txt', 'resolved a\n')
    write('b.txt', 'resolved b\n')
    git('add', '.')

    await scenario.finish(repoPath)
    await expect(detectConflictOperation(repoPath)).resolves.toBe('unknown')
    expect(git('log', '-1', '--format=%B')).toBe(`${MESSAGE}\n`)
  })

  it.each([
    { sequence: '--ff', flags: ['--ff'], later: 'later' },
    { sequence: 'empty later message', flags: [], later: '' }
  ])('finishes a cherry-pick sequence with "#" lines: $sequence', async ({ flags, later }) => {
    const { repoPath, git, write } = createFeatureBehindConflictingMain()
    git('checkout', '--quiet', '-B', 'feature', 'main~1')
    write('a.txt', 'feature a\n')
    git('commit', '--quiet', '-am', MESSAGE)
    for (const file of ['d.txt', 'e.txt']) {
      write(file, 'new\n')
      git('add', file)
      git('commit', '--quiet', '--allow-empty-message', '-m', later)
    }
    git('checkout', '--quiet', 'main')
    expect(() => git('cherry-pick', ...flags, 'main..feature')).toThrow()
    write('a.txt', 'resolved a\n')
    git('add', 'a.txt')

    await recoverSequencer(repoPath, 'cherry-pick', 'continue')
    await expect(detectConflictOperation(repoPath)).resolves.toBe('unknown')
    expect(git('ls-files')).toBe('a.txt\nb.txt\nc.txt\nd.txt\ne.txt\n')
    expect(git('log', '-1', '--format=%B', 'HEAD~2')).toBe(`${MESSAGE}\n`)
  })

  it.each([
    { message: 'untouched', edited: null, committed: MESSAGE },
    { message: 'edited', edited: 'edited subject\n', committed: 'edited subject\n' }
  ])('commits the $message message of a stopped fixup', async ({ edited, committed }) => {
    const { repoPath, git, write } = createFeatureBehindConflictingMain()
    git('checkout', '--quiet', '-B', 'feature', 'main~1')
    git('commit', '--quiet', '--allow-empty', '-m', MESSAGE)
    write('b.txt', 'fixed b\n')
    git('commit', '--quiet', '-a', '--fixup', 'HEAD')
    const autosquash = ['-c', 'sequence.editor=true', 'rebase', '-i', '--autosquash', 'main']
    expect(() => git(...autosquash)).toThrow()
    if (edited !== null) {
      write('.git/rebase-merge/message', edited)
    }
    write('b.txt', 'resolved b\n')
    git('add', 'b.txt')

    await continueRebase(repoPath, 'continue', { expected: await stopToken(repoPath) })
    await expect(detectConflictOperation(repoPath)).resolves.toBe('unknown')
    expect(git('log', '-1', '--format=%B')).toBe(`${committed}\n`)
  })

  it.each([
    {
      operation: 'merge',
      start: ['merge', '-m', MESSAGE, 'main'],
      finish: async (repoPath: string): Promise<unknown> => completeMerge(repoPath)
    },
    {
      operation: 'stopped fixup',
      start: ['-c', 'sequence.editor=true', 'rebase', '-i', '--autosquash', 'main'],
      finish: async (repoPath: string) =>
        continueRebase(repoPath, 'continue', { expected: await stopToken(repoPath) })
    }
  ])('keeps "#" lines when a $operation is retried after a failed hook', async (scenario) => {
    const { repoPath, git, write } = createFeatureBehindConflictingMain()
    git('checkout', '--quiet', '-B', 'feature', 'main~1')
    git('commit', '--quiet', '--allow-empty', '-m', MESSAGE)
    write('b.txt', 'fixed b\n')
    git('commit', '--quiet', '-a', '--fixup', 'HEAD')
    expect(() => git(...scenario.start)).toThrow()
    write('b.txt', 'resolved b\n')
    git('add', 'b.txt')

    const hooks = join(repoPath, '.git', 'no-hooks')
    mkdirSync(hooks)
    writeFileSync(join(hooks, 'prepare-commit-msg'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    const head = git('rev-parse', 'HEAD')
    await scenario.finish(repoPath)
    expect(git('rev-parse', 'HEAD')).toBe(head)
    rmSync(hooks, { recursive: true })

    await scenario.finish(repoPath)
    await expect(detectConflictOperation(repoPath)).resolves.toBe('unknown')
    expect(git('log', '-1', '--format=%B')).toBe(`${MESSAGE}\n`)
  })

  it.each([
    { stop: 'pick', start: ['rebase', '--merge', 'main'] },
    {
      stop: 'fixup',
      start: ['-c', 'sequence.editor=true', 'rebase', '-i', '--autosquash', 'main']
    }
  ])('keeps a later conflict list out of commits after a $stop with scissors', async (scenario) => {
    const { repoPath, git, write } = createFeatureBehindConflictingMain()
    git('config', 'commit.cleanup', 'scissors')
    git('checkout', '--quiet', '-B', 'feature', 'main~1')
    if (scenario.stop === 'fixup') {
      git('commit', '--quiet', '--allow-empty', '-m', MESSAGE)
    }
    write('a.txt', 'feature a\n')
    git(
      'commit',
      '--quiet',
      '-am',
      scenario.stop === 'fixup' ? 'fixup! #4123 Keep the query' : MESSAGE
    )
    write('b.txt', 'feature b\n')
    git('commit', '--quiet', '-am', 'subject two')
    expect(() => git(...scenario.start)).toThrow()

    write('a.txt', 'resolved a\n')
    git('add', 'a.txt')
    const first = await continueRebase(repoPath, 'continue', {
      expected: await stopToken(repoPath)
    })
    expect(first.outcome).toBe('conflicted')
    write('b.txt', 'resolved b\n')
    git('add', 'b.txt')
    await continueRebase(repoPath, 'continue', { expected: first.stop })

    await expect(detectConflictOperation(repoPath)).resolves.toBe('unknown')
    expect(git('log', '-1', '--format=%B', 'HEAD~1')).toBe(`${MESSAGE}\n`)
    expect(git('log', '-1', '--format=%B')).toBe('subject two\n\n')
  })

  it.skipIf(process.platform === 'win32')(
    'drops the editor help of a merge whose editor was killed',
    async () => {
      const { repoPath, git } = createFeatureBehindConflictingMain()
      git('checkout', '--quiet', '-B', 'side', 'main~1')
      git('commit', '--quiet', '--allow-empty', '-m', 'side')
      const env = { ...process.env, GIT_EDITOR: 'kill -HUP $PPID;:' }
      expect(() =>
        execFileSync('git', ['merge', '--edit', 'main'], { cwd: repoPath, env, stdio: 'ignore' })
      ).toThrow()
      expect(readFileSync(join(repoPath, '.git', 'MERGE_MSG'), 'utf8')).toMatch(/^#/m)

      await expect(completeMerge(repoPath)).resolves.toEqual({ success: true })
      expect(git('log', '-1', '--format=%B')).toBe("Merge branch 'main' into side\n\n")
    }
  )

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

  it('treats a stop token with a missing field as stale, never equal', async () => {
    const { repoPath, git, write } = createFeatureBehindConflictingMain()
    expect(() => git('rebase', 'main')).toThrow()
    write('a.txt', 'resolved a\n')
    git('add', 'a.txt')
    const stop = await stopToken(repoPath)
    if (!stop) {
      throw new Error('expected a stop')
    }
    for (const missing of ['head', 'step', 'incarnation'] as const) {
      await expect(
        continueRebase(repoPath, 'continue', { expected: { ...stop, [missing]: null } })
      ).resolves.toMatchObject({ outcome: 'stale' })
    }
    await expect(detectConflictOperation(repoPath)).resolves.toBe('rebase')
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

  it('reports an empty step on the apply backend so Continue is withheld', async () => {
    const { repoPath, git } = createFeatureBehindConflictingMain()
    // Git 2.25's default backend refuses to continue when the resolution changes nothing.
    expect(() => git('rebase', '--apply', 'main')).toThrow()
    git('checkout', '--ours', 'a.txt')
    git('add', 'a.txt')

    await expect(
      continueRebase(repoPath, 'continue', { expected: await stopToken(repoPath) })
    ).resolves.toMatchObject({ outcome: 'empty' })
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

  it('observes staged content changes at the same rebase stop', async () => {
    const { repoPath, git, write } = createFeatureBehindConflictingMain()
    expect(() => git('rebase', '--apply', 'main')).toThrow()
    git('checkout', '--ours', 'a.txt')
    git('add', 'a.txt')
    const empty = await continueRebase(repoPath, 'continue', {
      expected: await stopToken(repoPath)
    })
    expect(empty.outcome).toBe('empty')
    const unchanged = await continueRebase(repoPath, 'inspect')
    expect(unchanged.indexObservation).toBe(empty.indexObservation)
    expect(unchanged.hasStagedChanges).toBe(false)
    write('a.txt', 'first resolution\n')
    git('add', 'a.txt')
    const first = await continueRebase(repoPath, 'inspect')
    expect(first.hasStagedChanges).toBe(true)
    expect(first.indexObservation).not.toBe(empty.indexObservation)
    write('a.txt', 'second resolution\n')
    git('add', 'a.txt')
    const second = await continueRebase(repoPath, 'inspect')
    expect(second.hasStagedChanges).toBe(true)
    expect(second.indexObservation).not.toBe(first.indexObservation)
    expect(second.stop).toEqual(first.stop)
    const status = await getStatus(repoPath, { includeLineStats: false })
    expect(status.rebaseIndexObservation).toBe(second.indexObservation)
  })

  it('treats the merge backend dropping an empty pick before the next conflict as conflicted', async () => {
    const { repoPath, git } = createFeatureBehindConflictingMain()
    expect(() => git('rebase', '--merge', 'main')).toThrow()
    git('checkout', '--ours', 'a.txt')
    git('add', 'a.txt')
    const headBefore = git('rev-parse', 'HEAD')

    // HEAD stays put because the empty pick is dropped; only the step counter shows progress.
    await expect(
      continueRebase(repoPath, 'continue', { expected: await stopToken(repoPath) })
    ).resolves.toMatchObject({ outcome: 'conflicted' })
    expect(git('rev-parse', 'HEAD')).toBe(headBefore)
  })

  it('reports a repeated Continue after completion as not rebasing, not success', async () => {
    const { repoPath, git, write } = createFeatureBehindConflictingMain()
    expect(() => git('rebase', 'main')).toThrow()
    write('a.txt', 'resolved a\n')
    git('add', 'a.txt')
    const first = await continueRebase(repoPath, 'continue', {
      expected: await stopToken(repoPath)
    })
    write('b.txt', 'resolved b\n')
    git('add', 'b.txt')
    await continueRebase(repoPath, 'continue', { expected: first.stop })

    await expect(continueRebase(repoPath, 'continue', { expected: first.stop })).resolves.toEqual({
      outcome: 'not_rebasing'
    })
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
