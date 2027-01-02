import { mkdir, mkdtemp, readFile, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { discardStagedChanges } from './discard-staged-changes'

const beforeCommand = vi.hoisted(() => new Map<string, () => Promise<void>>())

vi.mock(import('../../command-runner/git-exec-file'), async (importOriginal) => {
  const real = await importOriginal()
  return {
    ...real,
    gitExecFileAsync: async (...[args, options]: Parameters<typeof real.gitExecFileAsync>) => {
      const edit = beforeCommand.get(args[0])
      if (edit) {
        beforeCommand.delete(args[0])
        await edit()
      }
      return real.gitExecFileAsync(args, options)
    }
  }
})

describe('discardStagedChanges', () => {
  let repo: string

  const git = (...args: string[]): string =>
    execFileSync('git', args, { cwd: repo, encoding: 'utf8' })
  const read = (relativePath: string): Promise<string> =>
    readFile(path.join(repo, relativePath), 'utf8')
  const exists = (relativePath: string): boolean => existsSync(path.join(repo, relativePath))
  const write = async (relativePath: string, content: string): Promise<void> => {
    await mkdir(path.dirname(path.join(repo, relativePath)), { recursive: true })
    await writeFile(path.join(repo, relativePath), content)
  }
  const commitAll = (directory = '.'): void => {
    const identity = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com']
    git('-C', directory, 'add', '-A')
    git('-C', directory, ...identity, 'commit', '-qm', 'initial')
  }
  const stageNestedRepo = async (): Promise<string> => {
    await write('library/work.txt', 'only in the nested repo\n')
    git('-C', 'library', 'init', '--quiet')
    commitAll('library')
    git('add', '--no-warn-embedded-repo', 'library')
    return git('-C', 'library', 'rev-parse', 'HEAD')
  }
  const status = (): string => git('-c', 'core.quotePath=false', 'status', '--porcelain')

  beforeEach(async () => {
    repo = await mkdtemp(path.join(tmpdir(), 'orca-discard-staged-'))
    git('init', '--quiet')
    git('config', 'core.autocrlf', 'false')
  })

  afterEach(async () => {
    beforeCommand.clear()
    await rm(repo, { recursive: true, force: true })
  })

  it('keeps edits hidden by index flags while discarding ordinary staged changes', async () => {
    await write('settings.json', 'original\n')
    commitAll()
    await write('settings.json', 'staged\n')
    await write('notes.txt', 'staged\n')
    await write('ordinary.txt', 'staged\n')
    git('add', '-A')
    git('update-index', '--assume-unchanged', 'settings.json')
    git('update-index', '--skip-worktree', 'notes.txt')
    await write('settings.json', 'local settings\n')
    await write('notes.txt', 'new draft\n')

    const paths = ['settings.json', 'notes.txt', 'ordinary.txt']
    expect((await discardStagedChanges(repo, paths)).keptWorktreePaths).toEqual([
      'settings.json',
      'notes.txt'
    ])
    expect(await read('settings.json')).toBe('local settings\n')
    expect(await read('notes.txt')).toBe('new draft\n')
    expect(exists('ordinary.txt')).toBe(false)
    expect(git('diff', '--cached', '--name-only')).toBe('')
  })

  it('preserves concurrent saves before unstage and before cleanup', async () => {
    await write('tracked.txt', 'original\n')
    await write('ordinary.txt', 'ordinary original\n')
    commitAll()
    for (const file of ['tracked.txt', 'added.txt', 'ordinary.txt', 'late.txt']) {
      await write(file, 'staged\n')
    }
    git('add', '-A')
    beforeCommand.set('reset', async () => {
      await write('tracked.txt', 'fresh tracked edit\n')
      await write('added.txt', 'fresh added edit\n')
    })
    beforeCommand.set('clean', () => write('late.txt', 'fresh edit before clean\n'))

    const result = await discardStagedChanges(repo, [
      'tracked.txt',
      'added.txt',
      'ordinary.txt',
      'late.txt'
    ])

    expect({
      tracked: await read('tracked.txt'),
      added: exists('added.txt') ? await read('added.txt') : null,
      late: exists('late.txt') ? await read('late.txt') : null,
      normal: await read('ordinary.txt'),
      kept: result.keptWorktreePaths,
      staged: git('diff', '--cached', '--name-only')
    }).toEqual({
      tracked: 'fresh tracked edit\n',
      added: 'fresh added edit\n',
      late: 'fresh edit before clean\n',
      normal: 'ordinary original\n',
      kept: ['tracked.txt', 'added.txt', 'late.txt'],
      staged: ''
    })
  })

  // Creating a symlink on Windows needs elevation.
  it.each(process.platform === 'win32' ? ['file'] : ['file', 'symlinked folder'])(
    'discards every addition when restoring a tracked %s removes one',
    async (kind) => {
      await write('shared/child', 'original\n')
      await (kind === 'file'
        ? write('item', 'original\n')
        : symlink('shared', path.join(repo, 'item')))
      commitAll()
      await rm(path.join(repo, 'item'))
      await write('item/child', 'staged\n')
      await write('ordinary.txt', 'staged\n')
      git('add', '-A')

      await expect(
        discardStagedChanges(repo, ['item', 'item/child', 'ordinary.txt'])
      ).resolves.toEqual({ keptWorktreePaths: [] })
      expect(await read(kind === 'file' ? 'item' : 'item/child')).toBe('original\n')
      expect(exists('ordinary.txt')).toBe(false)
      expect(status()).toBe('')
    }
  )

  it('only unstages a file that also has unstaged edits, keeping the working copy', async () => {
    await write('file.txt', 'initial\n')
    commitAll()
    await write('file.txt', 'staged\n')
    git('add', 'file.txt')
    await write('file.txt', 'staged\nplus unstaged edit\n')

    await expect(discardStagedChanges(repo, ['file.txt'])).resolves.toEqual({
      keptWorktreePaths: ['file.txt']
    })
    expect(await read('file.txt')).toBe('staged\nplus unstaged edit\n')
    expect(git('show', ':file.txt')).toBe('initial\n')
  })

  // Windows reports creation time as ctime, so a full stat check cannot see this edit there either.
  it.skipIf(process.platform === 'win32')(
    'keeps a same-size unstaged edit that core.checkStat=minimal would miss',
    async () => {
      const past = new Date('2020-01-01T00:00:00Z')
      await write('file.txt', 'aaaa\n')
      commitAll()
      await write('file.txt', 'bbbb\n')
      await utimes(path.join(repo, 'file.txt'), past, past)
      git('add', 'file.txt')
      // A new inode keeps the edit visible to a full stat check without waiting for ctime to move.
      await write('file.txt.next', 'cccc\n')
      await utimes(path.join(repo, 'file.txt.next'), past, past)
      await rename(path.join(repo, 'file.txt.next'), path.join(repo, 'file.txt'))
      git('config', 'core.checkStat', 'minimal')

      await expect(discardStagedChanges(repo, ['file.txt'])).resolves.toEqual({
        keptWorktreePaths: ['file.txt']
      })
      expect(await read('file.txt')).toBe('cccc\n')
      expect(git('show', ':file.txt')).toBe('aaaa\n')
    }
  )

  it('keeps the edited side of a staged rename and restores the other', async () => {
    await write('old.txt', 'content\n')
    commitAll()
    git('mv', 'old.txt', 'new.txt')
    await write('new.txt', 'content\nedited after the rename\n')

    await expect(discardStagedChanges(repo, ['new.txt', 'old.txt'])).resolves.toEqual({
      keptWorktreePaths: ['new.txt']
    })
    expect(await read('old.txt')).toBe('content\n')
    expect(await read('new.txt')).toBe('content\nedited after the rename\n')
    expect(status()).toBe('?? new.txt\n')
  })

  it('keeps unstaged edits to a staged case-only rename on a case-insensitive volume', async ({
    skip
  }) => {
    await write('Readme.md', 'original\n')
    if (!exists('README.md')) {
      skip()
      return
    }
    commitAll()
    git('mv', '-f', 'Readme.md', 'README.md')
    await write('README.md', 'original\nkeep this edit\n')

    await discardStagedChanges(repo, ['README.md', 'Readme.md'])

    expect(await read('README.md')).toBe('original\nkeep this edit\n')
    expect(status()).toBe(' M Readme.md\n')

    // Only the old name is staged here, so the selection never mentions the edited file.
    git('rm', '-q', '--cached', 'Readme.md')
    await discardStagedChanges(repo, ['Readme.md'])
    expect(await read('README.md')).toBe('original\nkeep this edit\n')

    git('reset', '-q')
    git('mv', '-f', 'Readme.md', 'README.md')
    await write('added.txt', 'staged\n')
    git('add', '-A')
    await expect(
      discardStagedChanges(repo, ['README.md', 'Readme.md', 'added.txt'])
    ).resolves.toEqual({ keptWorktreePaths: [] })
    expect(await read('Readme.md')).toBe('original\n')
    expect(status()).toBe('')
  })

  it('removes a staged new file without unstaged edits and keeps one with them', async () => {
    await write('base.txt', 'base\n')
    commitAll()
    await write('clean-new.txt', 'clean\n')
    await write('edited-new.txt', 'staged\n')
    git('add', 'clean-new.txt', 'edited-new.txt')
    await write('edited-new.txt', 'staged\nplus unstaged edit\n')

    await expect(discardStagedChanges(repo, ['clean-new.txt', 'edited-new.txt'])).resolves.toEqual({
      keptWorktreePaths: ['edited-new.txt']
    })
    expect(exists('clean-new.txt')).toBe(false)
    expect(await read('edited-new.txt')).toBe('staged\nplus unstaged edit\n')
    expect(status()).toBe('?? edited-new.txt\n')
  })

  it('unstages a new gitlink without deleting the nested repo or its local commit', async () => {
    await write('base.txt', 'base\n')
    commitAll()
    const head = await stageNestedRepo()
    await write('new.txt', 'discard me\n')
    git('add', 'new.txt')

    expect(await discardStagedChanges(repo, ['library', 'new.txt'])).toEqual({
      keptWorktreePaths: ['library']
    })
    expect(git('diff', '--cached', '--name-only')).toBe('')
    expect(git('-C', 'library', 'rev-parse', 'HEAD')).toBe(head)
    expect(await read('library/work.txt')).toBe('only in the nested repo\n')
    expect(exists('new.txt')).toBe(false)
  })

  it('does not restore old parent files into a directory replaced by a gitlink', async () => {
    await write('library/old.txt', 'old\n')
    commitAll()
    git('rm', '-q', 'library/old.txt')
    await stageNestedRepo()

    await discardStagedChanges(repo, ['library', 'library/old.txt'])

    expect(git('show', ':library/old.txt')).toBe('old\n')
    expect(exists('library/old.txt')).toBe(false)
    expect(await read('library/work.txt')).toBe('only in the nested repo\n')
  })

  it.each(['update', 'removal'])(
    'preserves the child index and working copy when discarding a staged submodule %s',
    async (change) => {
      await stageNestedRepo()
      git('config', '-f', '.gitmodules', 'submodule.library.path', 'library')
      git('config', 'submodule.library.active', 'true')
      git('config', 'submodule.recurse', 'true')
      commitAll()
      if (change === 'update') {
        git('config', 'submodule.library.ignore', 'dirty')
        await write('library/work.txt', 'next version\n')
        commitAll('library')
        git('add', 'library')
      } else {
        git('rm', '--cached', '-q', 'library')
      }
      await write('library/work.txt', 'child index\n')
      git('-C', 'library', 'add', 'work.txt')
      await write('library/work.txt', 'local draft\n')

      const result = await discardStagedChanges(repo, ['library'])

      expect(await read('library/work.txt')).toBe('local draft\n')
      expect(git('-C', 'library', 'show', ':work.txt')).toBe('child index\n')
      expect(git('diff', '--cached', '--name-only')).toBe('')
      expect(result.keptWorktreePaths).toEqual(['library'])
    }
  )

  it('keeps an untracked file that sits at a staged deletion', async () => {
    await write('file.txt', 'committed\n')
    commitAll()
    git('rm', '--cached', '--quiet', 'file.txt')
    await write('file.txt', 'untracked replacement\n')

    await expect(discardStagedChanges(repo, ['file.txt'])).resolves.toEqual({
      keptWorktreePaths: ['file.txt']
    })
    expect(await read('file.txt')).toBe('untracked replacement\n')
    expect(git('ls-files', '--', 'file.txt')).toBe('file.txt\n')
  })

  it('keeps ignored files that sit at staged deletions', async () => {
    await write('.env', 'committed\n')
    await write('build/out.js', 'committed\n')
    commitAll()
    await write('.gitignore', '.env\nbuild/\n')
    git('rm', '--cached', '--quiet', '.env', 'build/out.js')
    await write('.env', 'local edit\n')
    await write('build/out.js', 'local edit\n')

    await expect(discardStagedChanges(repo, ['.env', 'build/out.js'])).resolves.toEqual({
      keptWorktreePaths: ['.env', 'build/out.js']
    })
    expect(await read('.env')).toBe('local edit\n')
    expect(await read('build/out.js')).toBe('local edit\n')
    expect(git('ls-files', '--', '.env', 'build/out.js')).toBe('.env\nbuild/out.js\n')
  })
})
