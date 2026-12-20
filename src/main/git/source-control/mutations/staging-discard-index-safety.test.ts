import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runProcess } from '@orca/process-host'
import type * as GitDiscardPathSafety from '../../../../shared/git/paths/git-discard-path-safety'
import { bulkStageFiles, bulkUnstageFiles, unstageFile } from './staging'
import { bulkDiscardChanges, discardChanges } from './discard-changes'
import { applyIndexRemovals } from './selected-index-entries'
import { applyEmptyIndexRemovals } from './intent-to-add-discard'

const concurrentStageHook = vi.hoisted((): { beforeRemove: (() => Promise<void>) | null } => ({
  beforeRemove: null
}))

vi.mock('../../../../shared/git/paths/git-discard-path-safety', async (importOriginal) => {
  const actual = await importOriginal<typeof GitDiscardPathSafety>()
  return {
    ...actual,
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

  it('deletes an intent-to-add file when the worktree is a repository subdirectory', async () => {
    gitCommit(repo, 'initial')
    const folder = path.join(repo, 'folder')
    await mkdir(folder)
    await writeFile(path.join(folder, 'new.txt'), 'new\n')
    await git(['add', '--intent-to-add', 'folder/new.txt'])

    await bulkDiscardChanges(folder, ['new.txt'])

    await expect(readFile(path.join(folder, 'new.txt'), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT'
    })
    expect(await git(['status', '--porcelain'])).toBe('')
  })

  it('keeps both sources when another writer replaces one staged blob before deletion', async () => {
    await writeFile(path.join(repo, 'a'), 'original\n')
    await writeFile(path.join(repo, 'b'), 'original\n')
    gitCommit(repo, 'initial')
    const expectedOid = (await git(['rev-parse', ':a'])).trim()
    await writeFile(path.join(repo, 'b'), 'only in the index\n')
    await git(['add', 'b'])
    await rm(path.join(repo, 'a'))
    await rm(path.join(repo, 'b'))

    const sources = ['a', 'b'].map((repoRelativePath) => ({
      repoRelativePath,
      mode: '100644',
      expectedOid
    }))
    await expect(applyIndexRemovals(repo, sources, {})).rejects.toMatchObject({ code: 1 })
    expect(await git(['show', ':a'])).toBe('original\n')
    expect(await git(['show', ':b'])).toBe('only in the index\n')
  })

  it('keeps the source if the destination was unstaged before the deletion', async () => {
    await writeFile(path.join(repo, 'original'), 'before\n')
    gitCommit(repo, 'initial')
    const expectedOid = (await git(['rev-parse', ':original'])).trim()
    await rm(path.join(repo, 'original'))
    await writeFile(path.join(repo, 'moved'), 'before\n')
    await git(['add', 'moved'])
    await git(['reset', '--', 'moved'])
    const remove = {
      repoRelativePath: 'original',
      mode: '100644',
      expectedOid,
      destination: { repoRelativePath: 'moved', oid: expectedOid }
    }

    await expect(applyIndexRemovals(repo, [remove], {})).rejects.toMatchObject({ code: 1 })
    expect(await git(['show', ':original'])).toBe('before\n')
    expect(await git(['diff', '--cached', '--name-only'])).toBe('')
  })

  it('stages both moves when another writer already staged one deletion', async () => {
    await writeFile(path.join(repo, 'a.txt'), 'first\n')
    await writeFile(path.join(repo, 'b.txt'), 'second\n')
    gitCommit(repo, 'initial')
    await git(['mv', 'a.txt', 'one.txt'])
    await git(['mv', 'b.txt', 'two.txt'])
    await git(['reset', '--quiet', '--', 'a.txt', 'one.txt', 'b.txt', 'two.txt'])
    await git(['add', '-N', 'one.txt', 'two.txt'])
    await git(['add', '-u', '--', 'a.txt'])

    await bulkStageFiles(repo, [
      { path: 'one.txt', oldPath: 'a.txt' },
      { path: 'two.txt', oldPath: 'b.txt' }
    ])

    expect(await git(['ls-files'])).toBe('one.txt\ntwo.txt\n')
    expect(await git(['diff', '--name-only'])).toBe('')
  })

  it('restores an intent-to-add move of a tracked file past one chunk', async () => {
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

    await bulkDiscardChanges(repo, [{ path: 'moved.txt', oldPath: 'original.txt' }, ...newPaths])

    await expect(readFile(path.join(repo, 'moved.txt'), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT'
    })
    expect(await readFile(path.join(repo, 'original.txt'), 'utf8')).toBe(
      'line 1\nline 2\nline 3\nline 4\n'
    )
    expect(await git(['status', '--porcelain'])).toBe('')
  })

  it('leaves a selected rename alone when Git now pairs it with a different deletion', async () => {
    await writeFile(path.join(repo, 'first.txt'), 'first\n')
    await writeFile(path.join(repo, 'second.txt'), 'second\n')
    gitCommit(repo, 'initial')
    await rm(path.join(repo, 'first.txt'))
    await rm(path.join(repo, 'second.txt'))
    await writeFile(path.join(repo, 'new.txt'), 'second\n')
    await git(['add', '-N', 'new.txt'])

    await expect(discardChanges(repo, { path: 'new.txt', oldPath: 'first.txt' })).rejects.toThrow()

    expect(await readFile(path.join(repo, 'new.txt'), 'utf8')).toBe('second\n')
    await expect(readFile(path.join(repo, 'second.txt'), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT'
    })
  })

  it('restores tracked empty files while deleting more intent-to-add files than one chunk', async () => {
    await writeFile(path.join(repo, 'empty.txt'), '')
    gitCommit(repo, 'initial')
    await writeFile(path.join(repo, 'empty.txt'), 'edited\n')
    const newPaths = Array.from({ length: 101 }, (_, index) => `new-${index}.txt`)
    for (const newPath of newPaths) {
      await writeFile(path.join(repo, newPath), 'new\n')
    }
    await git(['add', '--intent-to-add', ...newPaths])

    await bulkDiscardChanges(repo, ['empty.txt', ...newPaths])

    expect(await readFile(path.join(repo, 'empty.txt'), 'utf8')).toBe('')
    expect(await git(['status', '--porcelain'])).toBe('')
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
      { repoRelativePath: 'ita-b.txt', mode: '100644', filePaths: ['ita-b.txt'] },
      { repoRelativePath: specialPath, mode: '100644', filePaths: [specialPath] }
    ])

    expect(removed).toEqual(['ita-a.txt', 'ita-b.txt', specialPath])
    expect(await git(['show', ':staged.txt'])).toBe('staged content\n')
    expect(await git(['diff', '--cached', '--name-only'])).toBe('staged.txt\n')
  })

  it('propagates fatal index lock errors from applyEmptyIndexRemovals', async () => {
    gitCommit(repo, 'initial')
    await writeFile(path.join(repo, 'locked.txt'), 'content\n')
    await git(['add', '--intent-to-add', 'locked.txt'])
    const lockPath = path.join(repo, '.git', 'index.lock')
    await writeFile(lockPath, '')

    try {
      await expect(
        applyEmptyIndexRemovals(repo, [
          { repoRelativePath: 'locked.txt', mode: '100644', filePaths: ['locked.txt'] }
        ])
      ).rejects.toThrow()
    } finally {
      await rm(lockPath, { force: true })
    }
  })

  it.each(modes)('unstages selected unborn paths on bulk=$bulk', async (mode) => {
    await writeFile(path.join(repo, 'selected.txt'), 'selected\n')
    await writeFile(path.join(repo, 'keep.txt'), 'keep\n')
    await git(['add', '.'])

    await mutate(mode, 'unstage', ['selected.txt'])

    expect(await git(['ls-files', '-z'])).toBe('keep.txt\0')
    expect(await readFile(path.join(repo, 'selected.txt'), 'utf8')).toBe('selected\n')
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
