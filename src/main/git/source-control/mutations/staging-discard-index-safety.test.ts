import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { runProcess } from '@orca/process-host'
import { bulkUnstageFiles, unstageFile } from './staging'
import { bulkDiscardChanges, discardChanges } from './discard-changes'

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
