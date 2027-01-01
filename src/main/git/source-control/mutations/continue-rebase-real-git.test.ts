import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { completeMerge } from './commit-changes'
import { detectConflictOperation } from './git-conflict-operation'
import { continueRebase } from './rebase-continue'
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
  const LIST = 'Keep search settings\n\n- By the sprint\n- Via the current profile\n'

  it('keeps list items after a rejected Continue with a custom comment character', async () => {
    const { repoPath, git, write } = createFeatureBehindConflictingMain()
    git('config', 'core.commentChar', '-')
    git('commit', '--amend', '--cleanup=verbatim', '-m', LIST)
    expect(() => git('rebase', '--merge', '--onto', 'main', 'feature~1', 'feature')).toThrow()
    write('b.txt', 'resolved b\n')
    git('add', 'b.txt')

    const hooks = join(repoPath, '.git', 'no-hooks')
    mkdirSync(hooks)
    writeFileSync(join(hooks, 'prepare-commit-msg'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    const resume = async () =>
      continueRebase(repoPath, 'continue', { expected: await stopToken(repoPath) })
    expect((await resume()).outcome).toBe('failed')
    rmSync(hooks, { recursive: true })
    expect((await resume()).outcome).toBe('completed')
    expect(git('log', '-1', '--format=%B')).toBe(`${LIST}\n`)
  })

  it('concludes a merge only with what its conflicts were last resolved to', async () => {
    const { repoPath, git, write } = createFeatureBehindConflictingMain()
    write('c.txt', 'feature c\n')
    git('commit', '--quiet', '-am', 'feature c')
    git('checkout', '--quiet', 'main')
    git('rm', '--quiet', 'c.txt')
    git('commit', '--quiet', '-m', 'main deletes c')
    expect(() => git('merge', 'feature')).toThrow()
    write('a.txt', 'resolved a\n')
    write('b.txt', 'resolved b\n')
    git('add', 'a.txt', 'b.txt', 'c.txt')
    write('a.txt', 'corrected a\n')
    const refused = { success: false }
    await expect(completeMerge(repoPath)).resolves.toMatchObject(refused)
    git('reset', '--quiet', '--', 'a.txt')
    await expect(completeMerge(repoPath)).resolves.toMatchObject(refused)

    git('add', 'a.txt')
    git('reset', '--quiet', '--', 'c.txt')
    expect(git('status', '--short', 'c.txt')).toBe('?? c.txt\n')
    await expect(completeMerge(repoPath)).resolves.toMatchObject(refused)

    git('add', 'c.txt')
    await expect(completeMerge(repoPath)).resolves.toMatchObject({ success: true })
    expect(git('show', 'HEAD:a.txt', 'HEAD:c.txt')).toBe('corrected a\nfeature c\n')
  })

  it('keeps By and Via bullets but not Git’s merge log credits', async () => {
    const { repoPath, git, write } = createFeatureBehindConflictingMain()
    git('config', 'core.commentChar', '-')
    git('checkout', '--quiet', '-B', 'feature', 'main~1')
    write('b.txt', 'feature b\n')
    git('commit', '-am', 'Keep filters', '--author=Another Author <other@example.test>')
    git('checkout', '--quiet', 'main')
    expect(() => git('merge', '--edit', '--log', '-m', LIST, 'feature')).toThrow()
    write('b.txt', 'resolved b\n')
    git('add', 'b.txt')

    await completeMerge(repoPath)
    expect(git('log', '-1', '--format=%B')).toBe(`${LIST}\n* feature:\n  Keep filters\n\n`)
  })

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
    { message: 'untouched', original: MESSAGE, edited: null },
    { message: 'edited', original: MESSAGE, edited: 'edited subject\n' },
    { message: 'bulleted', original: LIST, edited: null }
  ])('commits the $message message of a stopped fixup', async ({ original, edited }) => {
    const { repoPath, git, write } = createFeatureBehindConflictingMain()
    if (original === LIST) {
      git('config', 'core.commentChar', '-')
    }
    git('checkout', '--quiet', '-B', 'feature', 'main~1')
    git('commit', '--quiet', '--allow-empty', '-m', original)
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
    expect(git('log', '-1', '--format=%B')).toBe(`${edited ?? original}\n`)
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
