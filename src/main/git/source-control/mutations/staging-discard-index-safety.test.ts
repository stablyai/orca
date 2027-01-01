import { mkdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runProcess } from '@orca/process-host'
import type * as GitDiscardPathSafety from '#shared/git/paths/git-discard-path-safety'
import { createLocalGitProvider } from '../../../providers/git/local-provider'
import { bulkStageFiles, bulkUnstageFiles, stageFile, unstageFile } from './staging'
import { bulkDiscardChanges, discardChanges } from './discard-changes'
import { applyEmptyIndexRemovals } from './intent-to-add-discard'

const concurrentStageHook = vi.hoisted((): { beforeRemove: (() => Promise<void>) | null } => ({
  beforeRemove: null
}))

vi.mock('#shared/git/paths/git-discard-path-safety', async (importOriginal) => {
  const actual = await importOriginal<typeof GitDiscardPathSafety>()
  const overrides: Pick<
    typeof GitDiscardPathSafety,
    'removeSafeUntrackedDiscardTarget' | 'removeSafeUntrackedDiscardTargets'
  > = {
    removeSafeUntrackedDiscardTarget: async (worktreePath, filePath, removePath) => {
      if (concurrentStageHook.beforeRemove) {
        await concurrentStageHook.beforeRemove()
      }
      return actual.removeSafeUntrackedDiscardTarget(worktreePath, filePath, removePath)
    },
    removeSafeUntrackedDiscardTargets: async (worktreePath, filePaths, removePaths, beforeRemove) =>
      actual.removeSafeUntrackedDiscardTargets(worktreePath, filePaths, removePaths, async () => {
        await beforeRemove?.()
        if (concurrentStageHook.beforeRemove) {
          await concurrentStageHook.beforeRemove()
        }
      })
  }
  return { ...actual, ...overrides }
})

function gitInit(dir: string): void {
  execFileSync('git', ['init'], { cwd: dir, stdio: 'pipe' })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'pipe' })
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir, stdio: 'pipe' })
  // Git for Windows defaults to core.autocrlf=true, which would rewrite the index bytes asserted here.
  execFileSync('git', ['config', 'core.autocrlf', 'false'], { cwd: dir, stdio: 'pipe' })
}

function gitCommit(dir: string, message: string): void {
  execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'pipe' })
  execFileSync('git', ['commit', '-m', message, '--allow-empty'], { cwd: dir, stdio: 'pipe' })
}

const modes = [{ bulk: false }, { bulk: true }] as const

describe('staging and discard preserve index authority', () => {
  let repo: string

  beforeEach(() => {
    repo = mkdtempSync(path.join(tmpdir(), 'orca-real-git-'))
    gitInit(repo)
  })

  afterEach(async () => {
    concurrentStageHook.beforeRemove = null
    await rm(repo, { recursive: true, force: true })
  })

  async function git(args: string[], input?: string): Promise<string> {
    const result = await runProcess({ program: 'git', args, cwd: repo, input })
    expect(result.code, result.stderr).toBe(0)
    return result.stdout
  }

  function mutate(
    mode: (typeof modes)[number],
    action: 'unstage' | 'discard',
    filePaths: string[]
  ): Promise<unknown> {
    if (mode.bulk) {
      return (action === 'unstage' ? bulkUnstageFiles : bulkDiscardChanges)(repo, filePaths)
    }
    return (action === 'unstage' ? unstageFile : discardChanges)(repo, filePaths[0])
  }

  it('protects edits after switching away from the shown branch or detached commit', async () => {
    const file = path.join(repo, 'file.txt')
    const provider = createLocalGitProvider()
    const discard = (shownHead?: string) =>
      provider.discardChanges(repo, 'file.txt', undefined, shownHead)
    await git(['symbolic-ref', 'HEAD', 'refs/heads/A'])
    await writeFile(file, 'untracked')
    await discard('refs/heads/A')
    await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' })

    await writeFile(file, 'base')
    gitCommit(repo, 'initial')
    const first = (await git(['rev-parse', 'HEAD'])).trim()
    await git(['checkout', '-b', 'B'])
    await writeFile(file, 'B edits')
    await expect(discard('refs/heads/A')).rejects.toThrow('The branch changed on your computer.')
    expect(await readFile(file, 'utf8')).toBe('B edits')
    await discard()
    expect(await readFile(file, 'utf8')).toBe('base')

    await git(['checkout', '-b', 'topic'])
    const topic = (await provider.getStatus(repo)).branch
    await git(['checkout', '-b', 'topic\u00a0'])
    await writeFile(file, 'topic edits')
    await expect(discard(topic)).rejects.toThrow('The branch changed on your computer.')
    expect(await readFile(file, 'utf8')).toBe('topic edits')
    const current = (await provider.getStatus(repo)).branch
    expect(current).toBe('refs/heads/topic\u00a0')
    await discard(current)
    expect(await readFile(file, 'utf8')).toBe('base')

    gitCommit(repo, 'second')
    await git(['checkout', '--detach'])
    await writeFile(file, 'detached edits')
    await expect(discard(first)).rejects.toThrow('The branch changed on your computer.')
    expect(await readFile(file, 'utf8')).toBe('detached edits')
    await discard((await git(['rev-parse', 'HEAD'])).trim())
    expect(await readFile(file, 'utf8')).toBe('base')
  })

  it.each(modes)('preserves staged MM content during bulk=$bulk discard', async (mode) => {
    await writeFile(path.join(repo, 'file.txt'), 'committed\n')
    gitCommit(repo, 'initial')
    await writeFile(path.join(repo, 'file.txt'), 'staged\n')
    await git(['add', 'file.txt'])
    await writeFile(path.join(repo, 'file.txt'), 'working\n')

    await mutate(mode, 'discard', ['file.txt'])

    expect(await readFile(path.join(repo, 'file.txt'), 'utf8')).toBe('staged\n')
    expect(await git(['show', ':file.txt'])).toBe('staged\n')
    expect(await git(['diff', '--name-only'])).toBe('')
    expect(await git(['diff', '--cached', '--name-only'])).toBe('file.txt\n')
  })

  it.each(modes)('deletes an intent-to-add file on bulk=$bulk discard', async (mode) => {
    gitCommit(repo, 'initial')
    await writeFile(path.join(repo, 'new.txt'), 'new\n')
    await git(['add', '--intent-to-add', 'new.txt'])

    await mutate(mode, 'discard', ['new.txt'])

    await expect(readFile(path.join(repo, 'new.txt'), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT'
    })
    expect(await git(['status', '--porcelain'])).toBe('')
  })

  it.each(modes)(
    'keeps a folder that replaces an untracked file during bulk=$bulk discard',
    async (mode) => {
      const report = path.join(repo, 'report')
      const draft = path.join(report, 'draft.md')
      await writeFile(path.join(repo, '.gitignore'), '*.local\n')
      gitCommit(repo, 'initial')
      await writeFile(report, 'old output')
      concurrentStageHook.beforeRemove = async () => {
        await rename(report, path.join(repo, 'previous'))
        await mkdir(report)
        await writeFile(draft, 'new draft')
        await writeFile(path.join(report, 'notes.local'), 'ignored notes')
      }

      await mutate(mode, 'discard', ['report'])

      expect(await readFile(draft, 'utf8')).toBe('new draft')
      expect(await readFile(path.join(report, 'notes.local'), 'utf8')).toBe('ignored notes')
    }
  )

  it('does not revert edits to a newly staged child through a stale file selection', async () => {
    gitCommit(repo, 'initial')
    const draft = path.join(repo, 'report', 'draft.md')
    await mkdir(path.dirname(draft))
    await writeFile(draft, 'staged')
    await git(['add', 'report/draft.md'])
    await writeFile(draft, 'later edit')

    await expect(bulkDiscardChanges(repo, ['report'])).rejects.toThrow('is in the way')
    expect(await readFile(draft, 'utf8')).toBe('later edit')
  })

  it.each(modes)(
    'keeps a staged deletion when discarding its intent-to-add re-creation on bulk=$bulk',
    async (mode) => {
      await writeFile(path.join(repo, 'file.txt'), 'committed\n')
      gitCommit(repo, 'initial')
      await git(['rm', '--quiet', 'file.txt'])
      await writeFile(path.join(repo, 'file.txt'), 'recreated\n')
      await git(['add', '--intent-to-add', 'file.txt'])
      expect(await git(['status', '--porcelain'])).toBe('DA file.txt\n')

      await mutate(mode, 'discard', ['file.txt'])

      await expect(readFile(path.join(repo, 'file.txt'), 'utf8')).rejects.toMatchObject({
        code: 'ENOENT'
      })
      expect(await git(['status', '--porcelain'])).toBe('D  file.txt\n')
    }
  )

  it('deletes an intent-to-add copy of a moved tracked file past one chunk', async () => {
    await writeFile(path.join(repo, 'original.txt'), 'line 1\nline 2\nline 3\nline 4\n')
    gitCommit(repo, 'initial')
    await git(['mv', '--', 'original.txt', 'moved.txt'])
    await git(['reset', '--quiet', '--', 'original.txt', 'moved.txt'])
    const newPaths = Array.from({ length: 100 }, (_, index) => `new-${index}.txt`)
    for (const newPath of newPaths) {
      await writeFile(path.join(repo, newPath), 'new\n')
    }
    await git(['add', '--intent-to-add', 'moved.txt', ...newPaths])
    expect(await git(['status', '--porcelain', '--', 'original.txt', 'moved.txt'])).toBe(
      ' R original.txt -> moved.txt\n'
    )

    await bulkDiscardChanges(repo, ['moved.txt', ...newPaths])

    await expect(readFile(path.join(repo, 'moved.txt'), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT'
    })
    expect(await git(['status', '--porcelain'])).toBe(' D original.txt\n')
  })

  it.each(modes)(
    'preserves an intent-to-add file staged concurrently before bulk=$bulk discard removes it',
    async (mode) => {
      await writeFile(path.join(repo, 'tracked.txt'), 'committed\n')
      gitCommit(repo, 'initial')
      await writeFile(path.join(repo, 'tracked.txt'), 'modified\n')
      await writeFile(path.join(repo, 'race-staged.txt'), 'just staged\n')
      await writeFile(path.join(repo, 'still-ita.txt'), 'discard me\n')
      await git(['add', '--intent-to-add', 'race-staged.txt', 'still-ita.txt'])

      concurrentStageHook.beforeRemove = async () => {
        await git(['add', 'race-staged.txt'])
      }

      const targets = mode.bulk
        ? ['tracked.txt', 'race-staged.txt', 'still-ita.txt']
        : ['race-staged.txt']
      await mutate(mode, 'discard', targets)

      expect(await readFile(path.join(repo, 'race-staged.txt'), 'utf8')).toBe('just staged\n')
      expect(await git(['show', ':race-staged.txt'])).toBe('just staged\n')
      if (mode.bulk) {
        expect(await readFile(path.join(repo, 'tracked.txt'), 'utf8')).toBe('committed\n')
        await expect(readFile(path.join(repo, 'still-ita.txt'), 'utf8')).rejects.toMatchObject({
          code: 'ENOENT'
        })
        expect(await git(['status', '--porcelain'])).toBe('A  race-staged.txt\n')
      } else {
        expect(await git(['status', '--porcelain', '--', 'race-staged.txt'])).toBe(
          'A  race-staged.txt\n'
        )
      }
    }
  )

  it('stages the rest of a bulk selection when an untracked file vanished after listing', async () => {
    await writeFile(path.join(repo, 'edited.txt'), 'old\n')
    await writeFile(path.join(repo, 'deleted.txt'), 'old\n')
    await mkdir(path.join(repo, 'removed'))
    await writeFile(path.join(repo, 'removed/deleted.txt'), 'old\n')
    gitCommit(repo, 'initial')
    await writeFile(path.join(repo, 'edited.txt'), 'new\n')
    await rm(path.join(repo, 'deleted.txt'))
    await rm(path.join(repo, 'removed'), { recursive: true })

    await bulkStageFiles(repo, [
      'edited.txt',
      'vanished.txt',
      'deleted.txt',
      'removed',
      'gone/too.txt'
    ])

    expect(await git(['status', '--porcelain'])).toBe(
      'D  deleted.txt\nM  edited.txt\nD  removed/deleted.txt\n'
    )
  })

  it('stages valid paths when another selected path cannot be staged', async () => {
    await writeFile(path.join(repo, 'edited.txt'), 'old\n')
    gitCommit(repo, 'initial')
    // Git then also names edited.txt in a line-ending warning.
    await git(['config', 'core.autocrlf', 'true'])
    await writeFile(path.join(repo, 'edited.txt'), 'new\n')
    const nested = path.join(repo, 'nested')
    await mkdir(nested)
    gitInit(nested)

    await expect(bulkStageFiles(repo, ['edited.txt', 'nested'])).rejects.toThrow(
      'does not have a commit checked out'
    )

    expect(await git(['diff', '--cached', '--name-only'])).toBe('edited.txt\n')
  })

  it.skipIf(process.platform === 'win32').each(modes)(
    'stages files whose folder became a symlink on bulk=$bulk without touching the moved copies',
    async (mode) => {
      await mkdir(path.join(repo, 'skills/deep'), { recursive: true })
      await writeFile(path.join(repo, 'skills/a.md'), 'a\n')
      await writeFile(path.join(repo, 'skills/deep/b.md'), 'b\n')
      await writeFile(path.join(repo, 'edited.txt'), 'old\n')
      gitCommit(repo, 'initial')
      await writeFile(path.join(repo, 'edited.txt'), 'new\n')
      await rename(path.join(repo, 'skills'), path.join(repo, 'shared'))
      await symlink(path.join(repo, 'shared'), path.join(repo, 'skills'))

      await (mode.bulk
        ? bulkStageFiles(repo, ['edited.txt', 'skills/a.md', 'skills/deep/b.md'])
        : stageFile(repo, 'skills/a.md'))

      expect(await git(['diff', '--cached', '--name-status'])).toBe(
        mode.bulk ? 'M\tedited.txt\nD\tskills/a.md\nD\tskills/deep/b.md\n' : 'D\tskills/a.md\n'
      )
      expect(await readFile(path.join(repo, 'shared/a.md'), 'utf8')).toBe('a\n')
      expect(await readFile(path.join(repo, 'shared/deep/b.md'), 'utf8')).toBe('b\n')
    }
  )

  it('atomically refuses to drop a staged non-empty entry while removing intent-to-add siblings', async () => {
    gitCommit(repo, 'initial')
    const specialPath = 'dir with space/quote-é.txt'
    await mkdir(path.join(repo, 'dir with space'))
    await writeFile(path.join(repo, 'ita-a.txt'), 'a\n')
    await writeFile(path.join(repo, 'staged.txt'), 'staged content\n')
    await writeFile(path.join(repo, 'ita-b.txt'), 'b\n')
    await writeFile(path.join(repo, specialPath), 'special\n')
    await git(['add', '--intent-to-add', 'ita-a.txt', 'ita-b.txt', specialPath])
    await git(['add', 'staged.txt'])

    const removed = await applyEmptyIndexRemovals(repo, [
      { repoRelativePath: 'ita-a.txt', mode: '100644', filePaths: ['ita-a.txt'] },
      { repoRelativePath: 'staged.txt', mode: '100644', filePaths: ['staged.txt'] },
      // A stale recorded mode must not keep a still-empty entry in the index.
      { repoRelativePath: 'ita-b.txt', mode: '100755', filePaths: ['ita-b.txt'] },
      { repoRelativePath: specialPath, mode: '100644', filePaths: [specialPath] }
    ])

    expect(removed).toEqual(['ita-a.txt', 'ita-b.txt', specialPath])
    expect(await git(['show', ':staged.txt'])).toBe('staged content\n')
    expect(await git(['diff', '--cached', '--name-only'])).toBe('staged.txt\n')
  })

  it('stages a tracked file inside an ignored folder without reporting failure', async () => {
    await mkdir(path.join(repo, 'src', 'release'), { recursive: true })
    await writeFile(path.join(repo, 'src', 'release', 'x.ts'), 'committed\n')
    await writeFile(path.join(repo, '.gitignore'), 'release/\n')
    await git(['add', '--force', '--', 'src/release/x.ts'])
    gitCommit(repo, 'initial')
    await writeFile(path.join(repo, 'src', 'release', 'x.ts'), 'edited\n')
    await writeFile(path.join(repo, 'notes.txt'), 'notes\n')

    await stageFile(repo, 'src/release/x.ts')
    expect(await git(['show', ':src/release/x.ts'])).toBe('edited\n')
    await writeFile(path.join(repo, 'src', 'release', 'x.ts'), 'edited again\n')
    await bulkStageFiles(repo, ['src/release/x.ts', 'notes.txt'])

    expect(await git(['status', '--porcelain'])).toBe('A  notes.txt\nM  src/release/x.ts\n')
    expect(await git(['show', ':src/release/x.ts'])).toBe('edited again\n')
  })

  it.each(modes)('rejects an unresolved conflict on bulk=$bulk', async (mode) => {
    await writeFile(path.join(repo, 'file.txt'), 'base\n')
    gitCommit(repo, 'initial')
    const blobs = await Promise.all(
      ['base\n', 'ours\n', 'theirs\n'].map((content) =>
        git(['hash-object', '-w', '--stdin'], content)
      )
    )
    await git(
      ['update-index', '--index-info'],
      `0 ${'0'.repeat(40)}\tfile.txt\n${blobs
        .map((oid, index) => `100644 ${oid.trim()} ${index + 1}\tfile.txt\n`)
        .join('')}`
    )
    await writeFile(path.join(repo, 'file.txt'), 'conflict resolution in progress\n')
    const before = await git(['ls-files', '--unmerged', '-z'])

    await expect(mutate(mode, 'discard', ['file.txt'])).rejects.toThrow()

    expect(await readFile(path.join(repo, 'file.txt'), 'utf8')).toBe(
      'conflict resolution in progress\n'
    )
    expect(await git(['ls-files', '--unmerged', '-z'])).toBe(before)
  })
})
