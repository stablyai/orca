import '../../../../../config/scripts/test-runtime/environment/inherited-git-env-setup'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  CARRY_SYMLINKED_ANCESTOR_CODE,
  carryWorkingTreeChanges,
  type WorkingTreeCarryIo
} from '#shared/git/working-tree-carry/working-tree-change-carry'
import { normalizeWorkingTreeCarryResult } from '#shared/git/working-tree-carry/working-tree-carry-result'
import { openPinnedSubdirectory } from '../../../filesystem/pinned-subdirectory'
import { checkIgnoredPaths } from '../ignores/check-ignored-paths'
import { findExistingWorktreeSymlinkPaths } from '../../worktrees/content-paths/worktree-symlink-detection'
import {
  copyNodeWorkingTreeEntry,
  findNodeSymlinkedAncestor,
  isNodeStandaloneRepository,
  isNodeWorkingTreePathOccupied,
  sumNodeEntrySizes
} from './working-tree-change-carry-node-fs'

const tempPaths: string[] = []
afterEach(() => {
  for (const path of tempPaths.splice(0)) {
    rmSync(path, { recursive: true, force: true })
  }
})

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' })
}

const io: WorkingTreeCarryIo = {
  git: async (args, cwd, stdin) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe', input: stdin }),
  sumEntrySizes: sumNodeEntrySizes,
  copyEntry: copyNodeWorkingTreeEntry,
  isOccupied: isNodeWorkingTreePathOccupied,
  isStandaloneRepository: isNodeStandaloneRepository,
  findSharedLinks: async () => [],
  findIgnored: checkIgnoredPaths,
  findSymlinkedAncestor: findNodeSymlinkedAncestor
}

function createRepoWithChild(extraFiles: Record<string, string> = {}): {
  source: string
  target: string
} {
  const root = mkdtempSync(join(tmpdir(), 'orca-carry-'))
  tempPaths.push(root)
  const source = join(root, 'source')
  mkdirSync(source)
  git(source, 'init', '--quiet')
  git(source, 'config', 'user.name', 'Orca Test')
  git(source, 'config', 'user.email', 'orca@example.test')
  git(source, 'config', 'commit.gpgSign', 'false')
  git(source, 'config', 'core.hooksPath', '.git/no-hooks')
  writeFileSync(join(source, 'tracked.txt'), 'base\n')
  writeFileSync(join(source, 'staged.txt'), 'base\n')
  writeFileSync(join(source, '.gitignore'), 'ignored.log\n')
  for (const [name, contents] of Object.entries(extraFiles)) {
    mkdirSync(dirname(join(source, name)), { recursive: true })
    writeFileSync(join(source, name), contents)
  }
  git(source, 'add', '.')
  git(source, 'commit', '--quiet', '-m', 'base')
  const head = git(source, 'rev-parse', 'HEAD').trim()
  const target = join(root, 'target')
  git(source, 'worktree', 'add', '--quiet', '-b', 'child', target, head)
  return { source, target }
}

function ioCommittingBeforeStash(source: string, commitArgs: string[]): WorkingTreeCarryIo {
  return {
    ...io,
    git: async (args, cwd) => {
      if (args.includes('stash') && args.includes('create')) {
        git(source, ...commitArgs)
      }
      return git(cwd, ...args)
    }
  }
}

describe('carryWorkingTreeChanges', () => {
  it('copies tracked edits, staged edits and new files without touching the source', async () => {
    const { source, target } = createRepoWithChild()
    writeFileSync(join(source, 'tracked.txt'), 'edited\n')
    writeFileSync(join(source, 'staged.txt'), 'staged edit\n')
    git(source, 'add', 'staged.txt')
    mkdirSync(join(source, 'new-dir'))
    writeFileSync(join(source, 'new-dir', 'fresh.txt'), 'fresh\n')
    writeFileSync(join(source, 'ignored.log'), 'noise\n')
    const sourceStatusBefore = git(source, 'status', '--porcelain')

    const result = await carryWorkingTreeChanges(io, source, target)

    expect(result).toEqual({ ok: true, trackedChanges: true, untrackedCopied: 1 })
    expect(readFileSync(join(target, 'tracked.txt'), 'utf8')).toBe('edited\n')
    expect(readFileSync(join(target, 'staged.txt'), 'utf8')).toBe('staged edit\n')
    expect(readFileSync(join(target, 'new-dir', 'fresh.txt'), 'utf8')).toBe('fresh\n')
    expect(existsSync(join(target, 'ignored.log'))).toBe(false)
    expect(git(target, 'diff', '--cached', '--name-only')).toBe('')
    expect(git(source, 'status', '--porcelain')).toBe(sourceStatusBefore)
  })

  it('preserves binary files and executable bits', async () => {
    const { source, target } = createRepoWithChild()
    const binary = Buffer.from([0, 255, 1, 254, 0, 10, 13])
    writeFileSync(join(source, 'blob.bin'), binary)
    writeFileSync(join(source, 'run.sh'), '#!/bin/sh\n')
    chmodSync(join(source, 'run.sh'), 0o755)

    const result = await carryWorkingTreeChanges(io, source, target)

    expect(result.ok).toBe(true)
    expect(readFileSync(join(target, 'blob.bin')).equals(binary)).toBe(true)
    if (process.platform !== 'win32') {
      expect(lstatSync(join(target, 'run.sh')).mode & 0o111).not.toBe(0)
    }
  })

  it.skipIf(process.platform === 'win32')('copies a symlink without dereferencing it', async () => {
    const { source, target } = createRepoWithChild()
    symlinkSync('tracked.txt', join(source, 'link-to-tracked'))

    expect(await carryWorkingTreeChanges(io, source, target)).toEqual({
      ok: true,
      trackedChanges: false,
      untrackedCopied: 1
    })
    expect(readlinkSync(join(target, 'link-to-tracked'))).toBe('tracked.txt')
  })

  it('excludes an untracked nested repository from the carried files', async () => {
    const { source, target } = createRepoWithChild()
    writeFileSync(join(source, 'tracked.txt'), 'edited\n')
    const nestedDir = join(source, 'nested')
    mkdirSync(nestedDir)
    git(nestedDir, 'init', '--quiet')
    writeFileSync(join(nestedDir, 'inner.txt'), 'inner\n')
    writeFileSync(join(source, 'plain.txt'), 'plain\n')

    const result = await carryWorkingTreeChanges(io, source, target)

    expect(result).toEqual({
      ok: true,
      trackedChanges: true,
      untrackedCopied: 1,
      omitted: ['nested/']
    })
    expect(readFileSync(join(target, 'tracked.txt'), 'utf8')).toBe('edited\n')
    expect(readFileSync(join(target, 'plain.txt'), 'utf8')).toBe('plain\n')
    expect(existsSync(join(target, 'nested'))).toBe(false)
  })

  it('carries past a shared folder link that a directory-only ignore rule cannot hide', async () => {
    const { source, target } = createRepoWithChild({ '.gitignore': 'node_modules/\n' })
    mkdirSync(join(source, 'node_modules'))
    symlinkSync(join(source, 'node_modules'), join(target, 'node_modules'), 'junction')
    writeFileSync(join(source, 'tracked.txt'), 'edited\n')

    const result = await carryWorkingTreeChanges(
      {
        ...io,
        findSharedLinks: (root) => findExistingWorktreeSymlinkPaths(root, ['node_modules'])
      },
      source,
      target
    )

    expect(result).toEqual({ ok: true, trackedChanges: true, untrackedCopied: 0 })
    expect(readFileSync(join(target, 'tracked.txt'), 'utf8')).toBe('edited\n')
    expect(lstatSync(join(target, 'node_modules')).isSymbolicLink()).toBe(true)
  })

  it('carries edits to a file renamed only by letter case', async () => {
    const { source, target } = createRepoWithChild({ 'Readme.txt': 'text\n' })
    git(source, 'mv', 'Readme.txt', 'README.txt')
    writeFileSync(join(source, 'README.txt'), 'edited\n')

    expect(await carryWorkingTreeChanges(io, source, target)).toMatchObject({ ok: true })
    expect(readFileSync(join(target, 'README.txt'), 'utf8')).toBe('edited\n')
  })

  it('carries a folder replaced by a file, unless the target folder holds something else', async () => {
    const { source, target } = createRepoWithChild()
    mkdirSync(join(source, 'item'))
    writeFileSync(join(source, 'item', 'part.txt'), 'part\n')
    git(source, 'add', '.')
    git(source, 'commit', '--quiet', '-m', 'folder')
    git(target, 'reset', '--quiet', '--hard', git(source, 'rev-parse', 'HEAD').trim())
    rmSync(join(source, 'item'), { recursive: true })
    writeFileSync(join(source, 'item'), 'now a file\n')
    writeFileSync(join(target, 'item', 'ignored.log'), 'keep me\n')

    expect(await carryWorkingTreeChanges(io, source, target)).toEqual({
      ok: false,
      reason: 'target_dirty',
      detail: 'item'
    })
    expect(readFileSync(join(target, 'item', 'ignored.log'), 'utf8')).toBe('keep me\n')

    rmSync(join(target, 'item', 'ignored.log'))
    mkdirSync(join(target, 'item', 'empty'))
    expect(await carryWorkingTreeChanges(io, source, target)).toMatchObject({
      reason: 'target_dirty',
      detail: 'item'
    })

    rmSync(join(target, 'item', 'empty'), { recursive: true })
    expect(await carryWorkingTreeChanges(io, source, target)).toMatchObject({ ok: true })
    expect(readFileSync(join(target, 'item'), 'utf8')).toBe('now a file\n')
  })

  it('names index-only removals and submodule changes that stay behind', async () => {
    const { source, target } = createRepoWithChild({ 'secret.env': 'token\n' })
    const pointer = git(source, 'rev-parse', 'HEAD').trim()
    mkdirSync(join(source, 'vendor'))
    git(source, 'update-index', '--add', '--cacheinfo', `160000,${pointer},vendor`)
    git(source, 'rm', '--quiet', '--cached', 'secret.env')
    writeFileSync(join(source, '.git', 'info', 'exclude'), 'secret.env\n')

    const result = await carryWorkingTreeChanges(io, source, target)

    expect(result).toMatchObject({ ok: true, omitted: ['vendor', 'secret.env'] })
  })

  it('never copies edits to an ignored file that was removed from the index', async () => {
    const { source, target } = createRepoWithChild({
      'secret.env': 'old token\n',
      'config/ñ/secret.env': 'old nested\n',
      'config/ñ/open.txt': 'base\n'
    })
    git(source, 'rm', '--quiet', '--cached', 'secret.env', 'config/ñ/secret.env')
    writeFileSync(join(source, '.git', 'info', 'exclude'), 'secret.env\n')
    writeFileSync(join(source, 'secret.env'), 'new token\n')
    writeFileSync(join(source, 'config', 'ñ', 'secret.env'), 'new nested\n')
    writeFileSync(join(source, 'config', 'ñ', 'open.txt'), 'edited\n')
    writeFileSync(join(source, 'tracked.txt'), 'edited\n')
    const sourceStatus = git(source, 'status', '--porcelain')

    expect(await carryWorkingTreeChanges(io, source, target)).toMatchObject({
      ok: true,
      omitted: ['config/ñ/secret.env', 'secret.env']
    })
    expect(readFileSync(join(target, 'secret.env'), 'utf8')).toBe('old token\n')
    expect(readFileSync(join(target, 'config', 'ñ', 'secret.env'), 'utf8')).toBe('old nested\n')
    expect(readFileSync(join(target, 'config', 'ñ', 'open.txt'), 'utf8')).toBe('edited\n')
    expect(git(target, 'diff', '--name-only', '-z')).toBe('config/ñ/open.txt\0tracked.txt\0')
    expect(git(source, 'status', '--porcelain')).toBe(sourceStatus)
  })

  it('keeps a file staged in the target while it leaves out an ignored edit', async () => {
    const { source, target } = createRepoWithChild({ 'config/secret.env': 'old token\n' })
    git(source, 'rm', '--quiet', '--cached', 'config/secret.env')
    writeFileSync(join(source, '.git', 'info', 'exclude'), 'secret.env\n')
    writeFileSync(join(source, 'config', 'secret.env'), 'new token\n')

    const result = await carryWorkingTreeChanges(
      {
        ...io,
        findIgnored: async (root, paths) => {
          writeFileSync(join(target, 'mine.txt'), 'mine\n')
          git(target, 'add', 'mine.txt')
          return io.findIgnored(root, paths)
        }
      },
      source,
      target
    )

    expect(result).toEqual({ ok: false, reason: 'target_dirty' })
    expect(git(target, 'status', '--porcelain')).toBe('A  mine.txt\n')
  })

  it('never replaces ignored target files that appear before the changes are applied', async () => {
    const { source, target } = createRepoWithChild({ '.gitignore': '.env\ncache/\n' })
    mkdirSync(join(source, 'config'))
    writeFileSync(join(source, '.env'), 'source\n')
    writeFileSync(join(source, 'cache'), 'source\n')
    writeFileSync(join(source, 'config', '.env'), 'source\n')
    git(source, 'add', '--force', '.env', 'cache', 'config/.env')

    const result = await carryWorkingTreeChanges(
      {
        ...io,
        git: async (args, cwd, stdin) => {
          if (args.includes('apply')) {
            writeFileSync(join(target, '.env'), 'mine\n')
            mkdirSync(join(target, 'cache'))
            writeFileSync(join(target, 'cache', 'entry'), 'mine\n')
          }
          return io.git(args, cwd, stdin)
        }
      },
      source,
      target
    )

    expect(result).toMatchObject({ ok: false, reason: 'partially_applied' })
    expect(readFileSync(join(target, '.env'), 'utf8')).toBe('mine\n')
    expect(readFileSync(join(target, 'cache', 'entry'), 'utf8')).toBe('mine\n')
    unlinkSync(join(target, '.env'))
    rmSync(join(target, 'cache'), { recursive: true })
    expect(await carryWorkingTreeChanges(io, source, target)).toMatchObject({ ok: true })
    expect(readFileSync(join(target, 'config', '.env'), 'utf8')).toBe('source\n')
    expect(git(target, 'diff', '--cached', '--name-only')).toBe('')
  })

  it('skips an untracked file deleted after it was listed', async () => {
    const { source, target } = createRepoWithChild()
    writeFileSync(join(source, 'gone.txt'), 'gone\n')
    writeFileSync(join(source, 'kept.txt'), 'kept\n')

    const result = await carryWorkingTreeChanges(
      {
        ...io,
        git: async (args, cwd) => {
          const output = git(cwd, ...args)
          if (args[0] === 'ls-files') {
            rmSync(join(source, 'gone.txt'), { force: true })
          }
          return output
        }
      },
      source,
      target
    )

    expect(result).toEqual({ ok: true, trackedChanges: false, untrackedCopied: 1 })
    expect(existsSync(join(target, 'gone.txt'))).toBe(false)
  })

  it('leaves carried changes unstaged when the user sets stash.index', async () => {
    const { source, target } = createRepoWithChild()
    git(source, 'config', 'stash.index', 'true')
    writeFileSync(join(source, 'staged.txt'), 'staged edit\n')
    git(source, 'add', 'staged.txt')

    expect(await carryWorkingTreeChanges(io, source, target)).toMatchObject({ ok: true })
    expect(git(target, 'diff', '--cached', '--name-only')).toBe('')
  })

  it('carries a staged deletion and a staged rename as unstaged changes', async () => {
    const { source, target } = createRepoWithChild({
      'to-delete.txt': 'gone\n',
      'to-rename.txt': 'renamed\n'
    })
    git(source, 'rm', '--quiet', 'to-delete.txt')
    git(source, 'mv', 'to-rename.txt', 'renamed.txt')

    const result = await carryWorkingTreeChanges(io, source, target)

    expect(result).toEqual({ ok: true, trackedChanges: true, untrackedCopied: 0 })
    expect(existsSync(join(target, 'to-delete.txt'))).toBe(false)
    expect(existsSync(join(target, 'to-rename.txt'))).toBe(false)
    expect(readFileSync(join(target, 'renamed.txt'), 'utf8')).toBe('renamed\n')
    expect(git(target, 'diff', '--cached', '--name-only')).toBe('')
  })

  it('refuses without writing when the target is on a different commit', async () => {
    const { source, target } = createRepoWithChild()
    writeFileSync(join(target, 'tracked.txt'), 'target commit\n')
    git(target, 'commit', '--quiet', '-am', 'diverge')
    writeFileSync(join(source, 'tracked.txt'), 'edited\n')

    expect(await carryWorkingTreeChanges(io, source, target)).toEqual({
      ok: false,
      reason: 'base_mismatch'
    })
    expect(readFileSync(join(target, 'tracked.txt'), 'utf8')).toBe('target commit\n')
  })

  it('refuses without writing when the target already has changes', async () => {
    const { source, target } = createRepoWithChild()
    writeFileSync(join(target, 'tracked.txt'), 'dirty\n')
    writeFileSync(join(source, 'new.txt'), 'x\n')

    expect(await carryWorkingTreeChanges(io, source, target)).toEqual({
      ok: false,
      reason: 'target_dirty'
    })
    expect(existsSync(join(target, 'new.txt'))).toBe(false)
  })

  it('refuses without writing when new files exceed the size cap', async () => {
    const { source, target } = createRepoWithChild()
    writeFileSync(join(source, 'new.txt'), 'x\n')
    const cappedIo: WorkingTreeCarryIo = { ...io, sumEntrySizes: async () => 201 * 1024 * 1024 }

    expect(await carryWorkingTreeChanges(cappedIo, source, target)).toEqual({
      ok: false,
      reason: 'too_large'
    })
    expect(existsSync(join(target, 'new.txt'))).toBe(false)
  })

  it('keeps a concurrent edit to a copied path when a later write fails', async () => {
    const { source, target } = createRepoWithChild()
    writeFileSync(join(source, 'tracked.txt'), 'from source\n')
    writeFileSync(join(source, 'copy-a.txt'), 'a\n')
    writeFileSync(join(source, 'copy-b.txt'), 'b\n')
    const interruptedIo: WorkingTreeCarryIo = {
      ...io,
      copyEntry: async (fromRoot, toRoot, relativePath, maxBytes) => {
        if (relativePath === 'copy-b.txt') {
          writeFileSync(join(target, 'tracked.txt'), 'new child edit\n')
          throw new Error('simulated disk failure')
        }
        return copyNodeWorkingTreeEntry(fromRoot, toRoot, relativePath, maxBytes)
      }
    }

    expect(await carryWorkingTreeChanges(interruptedIo, source, target)).toMatchObject({
      ok: false,
      reason: 'partially_applied'
    })
    expect(readFileSync(join(target, 'tracked.txt'), 'utf8')).toBe('new child edit\n')
    expect(readFileSync(join(target, 'copy-a.txt'), 'utf8')).toBe('a\n')
  })

  it('copies an edited file left on disk after removal from the source index', async () => {
    const { source, target } = createRepoWithChild()
    git(source, 'rm', '--cached', 'tracked.txt')
    writeFileSync(join(source, 'tracked.txt'), 'untracked replacement\n')

    expect(await carryWorkingTreeChanges(io, source, target)).toEqual({
      ok: true,
      trackedChanges: true,
      untrackedCopied: 0
    })
    expect(readFileSync(join(target, 'tracked.txt'), 'utf8')).toBe('untracked replacement\n')
    expect(git(target, 'diff', '--cached')).toBe('')
    expect(git(source, 'status', '--porcelain')).toBe('D  tracked.txt\n?? tracked.txt\n')
  })

  it('refuses without writing when an untracked source file collides with an existing target file', async () => {
    const { source, target } = createRepoWithChild({ '.gitignore': 'ignored.log\n.env\n' })
    // Why: unstage the ignore rule so `.env` becomes an untracked (carriable) file in the source.
    writeFileSync(join(source, '.gitignore'), 'ignored.log\n')
    writeFileSync(join(source, '.env'), 'source-secret\n')
    writeFileSync(join(target, '.env'), 'target-secret\n')

    const result = await carryWorkingTreeChanges(io, source, target)

    expect(result).toEqual({ ok: false, reason: 'target_dirty', detail: '.env' })
    expect(readFileSync(join(target, '.env'), 'utf8')).toBe('target-secret\n')
    expect(git(target, 'status', '--porcelain', '--untracked-files=normal')).toBe('')
  })

  it('refuses without writing when a force-added staged file collides with an existing ignored target file', async () => {
    const { source, target } = createRepoWithChild({ '.gitignore': 'ignored.log\n.env\n' })
    writeFileSync(join(source, '.env'), 'source-secret\n')
    git(source, 'add', '-f', '.env')
    writeFileSync(join(target, '.env'), 'target-secret\n')

    const result = await carryWorkingTreeChanges(io, source, target)

    expect(result).toEqual({ ok: false, reason: 'target_dirty', detail: '.env' })
    expect(readFileSync(join(target, '.env'), 'utf8')).toBe('target-secret\n')
  })

  it('refuses without writing when the parent commits between the base check and the stash', async () => {
    const { source, target } = createRepoWithChild()
    writeFileSync(join(source, 'tracked.txt'), 'edited\n')
    writeFileSync(join(source, 'staged.txt'), 'committed mid-carry\n')
    const racingIo = ioCommittingBeforeStash(source, [
      'commit',
      '--quiet',
      '-m',
      'mid',
      'staged.txt'
    ])

    expect(await carryWorkingTreeChanges(racingIo, source, target)).toEqual({
      ok: false,
      reason: 'base_mismatch'
    })
    expect(git(target, 'status', '--porcelain', '--untracked-files=normal')).toBe('')
    expect(readFileSync(join(target, 'tracked.txt'), 'utf8')).toBe('base\n')
  })

  it('refuses without writing when the parent commits every tracked edit before the stash', async () => {
    const { source, target } = createRepoWithChild()
    writeFileSync(join(source, 'tracked.txt'), 'edited\n')
    writeFileSync(join(source, 'new.txt'), 'new\n')
    const racingIo = ioCommittingBeforeStash(source, ['commit', '--quiet', '-am', 'mid'])

    expect(await carryWorkingTreeChanges(racingIo, source, target)).toEqual({
      ok: false,
      reason: 'base_mismatch'
    })
    expect(existsSync(join(target, 'new.txt'))).toBe(false)
  })

  it.skipIf(process.platform === 'win32')(
    'refuses without writing when a carried path sits under a symlinked target directory',
    async () => {
      const { source, target } = createRepoWithChild()
      const outside = join(source, '..', 'outside')
      mkdirSync(outside)
      symlinkSync('../outside', join(source, 'link'))
      git(source, 'add', 'link')
      git(source, 'commit', '--quiet', '-m', 'add link')
      git(target, 'reset', '--quiet', '--hard', git(source, 'rev-parse', 'HEAD').trim())
      // Why: the source swaps the tracked symlink for a real directory; stash create does not record that.
      rmSync(join(source, 'link'))
      mkdirSync(join(source, 'link'))
      writeFileSync(join(source, 'link', 'foo'), 'carried\n')

      const result = await carryWorkingTreeChanges(io, source, target)

      expect(result).toEqual({
        ok: false,
        reason: 'target_dirty',
        detail: 'A carried path is behind a symlinked folder: link/foo'
      })
      expect(existsSync(join(outside, 'foo'))).toBe(false)
      expect(lstatSync(join(target, 'link')).isSymbolicLink()).toBe(true)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'refuses the remaining paths when the stash creates a symlinked folder',
    async () => {
      const { source, target } = createRepoWithChild({ d: 'file\n' })
      const outside = join(source, '..', 'outside')
      mkdirSync(outside)
      writeFileSync(join(outside, 'foo'), 'precious\n')
      // Why: the index type-changes `d` to a symlink, while the worktree holds a real `d/foo`.
      rmSync(join(source, 'd'))
      symlinkSync('../outside', join(source, 'd'))
      git(source, 'add', 'd')
      rmSync(join(source, 'd'))
      mkdirSync(join(source, 'd'))
      writeFileSync(join(source, 'd', 'foo'), 'new\n')

      const result = await carryWorkingTreeChanges(io, source, target)

      expect(result).toMatchObject({ ok: false, reason: 'partially_applied' })
      expect(readFileSync(join(outside, 'foo'), 'utf8')).toBe('precious\n')
    }
  )

  it.skipIf(process.platform === 'win32')(
    'refuses to copy through a symlinked target directory',
    async () => {
      const { target } = createRepoWithChild()
      const outside = join(target, '..', 'outside')
      mkdirSync(outside)
      writeFileSync(join(outside, 'foo'), 'precious\n')
      symlinkSync('../outside', join(target, 'link'))
      const source = mkdtempSync(join(tmpdir(), 'orca-carry-src-'))
      tempPaths.push(source)
      mkdirSync(join(source, 'link'))
      writeFileSync(join(source, 'link', 'bar'), 'carried\n')

      await expect(copyNodeWorkingTreeEntry(source, target, 'link/bar', 100)).rejects.toMatchObject(
        {
          code: CARRY_SYMLINKED_ANCESTOR_CODE
        }
      )
      expect(existsSync(join(outside, 'bar'))).toBe(false)
      expect(readFileSync(join(outside, 'foo'), 'utf8')).toBe('precious\n')
    }
  )

  it.skipIf(process.platform === 'win32')(
    'keeps writing to the opened folder after another process swaps it for a link',
    async (context) => {
      const root = mkdtempSync(join(tmpdir(), 'orca-carry-swap-'))
      tempPaths.push(root)
      mkdirSync(join(root, 'target', 'd'), { recursive: true })
      const { dev, ino } = lstatSync(join(root, 'target', 'd'))
      if (process.platform === 'darwin' && !existsSync(`/.vol/${dev}/${ino}`)) {
        context.skip('This disk cannot reopen a folder by its identity.')
      }
      mkdirSync(join(root, 'outside'))
      const pinned = await openPinnedSubdirectory(join(root, 'target'), ['d'], {
        create: false,
        pinOnMac: true
      })
      renameSync(join(root, 'target', 'd'), join(root, 'moved'))
      symlinkSync(join(root, 'outside'), join(root, 'target', 'd'))

      writeFileSync(join(pinned!.dirPath, 'file'), 'carried\n')
      symlinkSync('anywhere', join(pinned!.dirPath, 'link'))
      await pinned!.close()

      expect(readdirSync(join(root, 'outside'))).toEqual([])
      expect(readdirSync(join(root, 'moved')).sort()).toEqual(['file', 'link'])
    }
  )

  it('keeps a target file that appeared mid-carry when copying onto it fails with EEXIST', async () => {
    const { source, target } = createRepoWithChild()
    writeFileSync(join(source, 'copy-a.txt'), 'a\n')
    writeFileSync(join(source, 'copy-b.txt'), 'b\n')
    const racingIo: WorkingTreeCarryIo = {
      ...io,
      copyEntry: async (fromRoot, toRoot, relativePath, maxBytes) => {
        if (relativePath === 'copy-b.txt') {
          writeFileSync(join(toRoot, 'copy-b.txt'), 'not ours\n')
        }
        return copyNodeWorkingTreeEntry(fromRoot, toRoot, relativePath, maxBytes)
      }
    }

    const result = await carryWorkingTreeChanges(racingIo, source, target)

    expect(result).toMatchObject({ ok: false, reason: 'partially_applied' })
    expect(readFileSync(join(target, 'copy-b.txt'), 'utf8')).toBe('not ours\n')
    expect(readFileSync(join(target, 'copy-a.txt'), 'utf8')).toBe('a\n')
  })

  it('reports a partial result if a write was interrupted', async () => {
    const { source, target } = createRepoWithChild()
    writeFileSync(join(source, 'copy-a.txt'), 'a\n')
    writeFileSync(join(source, 'copy-b.txt'), 'b\n')
    const failingIo: WorkingTreeCarryIo = {
      ...io,
      copyEntry: async (fromRoot, toRoot, relativePath, maxBytes) => {
        if (relativePath === 'copy-b.txt') {
          writeFileSync(join(toRoot, 'copy-b.txt'), 'partial')
          throw Object.assign(new Error('simulated disk failure'), { code: 'EIO' })
        }
        return copyNodeWorkingTreeEntry(fromRoot, toRoot, relativePath, maxBytes)
      }
    }

    const result = await carryWorkingTreeChanges(failingIo, source, target)

    expect(result).toMatchObject({ ok: false, reason: 'partially_applied' })
    expect(readFileSync(join(target, 'copy-b.txt'), 'utf8')).toBe('partial')
  })

  it('returns a preflight failure when Git cannot stash an intent-to-add file', async () => {
    const { source, target } = createRepoWithChild()
    writeFileSync(join(source, 'tracked.txt'), 'edited\n')
    writeFileSync(join(source, 'intent.txt'), 'later\n')
    git(source, 'add', '-N', 'intent.txt')

    const result = await carryWorkingTreeChanges(io, source, target)

    expect(result).toEqual({
      ok: false,
      reason: 'source_snapshot_failed',
      detail: expect.stringContaining('intent.txt')
    })
    expect(git(target, 'status', '--porcelain', '--untracked-files=normal')).toBe('')
  })

  it('creates the stash with a fixed identity so hosts without user.email can carry', async () => {
    const { source, target } = createRepoWithChild()
    writeFileSync(join(source, 'tracked.txt'), 'edited\n')
    const calls: string[][] = []
    const recordingIo: WorkingTreeCarryIo = {
      ...io,
      git: async (args, cwd) => {
        calls.push(args)
        return git(cwd, ...args)
      }
    }

    expect((await carryWorkingTreeChanges(recordingIo, source, target)).ok).toBe(true)
    expect(calls).toContainEqual([
      '-c',
      'user.name=Orca',
      '-c',
      'user.email=orca@localhost',
      'stash',
      'create'
    ])
  })
})

describe('normalizeWorkingTreeCarryResult', () => {
  it('keeps valid results and rejects garbage', () => {
    expect(
      normalizeWorkingTreeCarryResult({ ok: true, trackedChanges: true, untrackedCopied: 2 })
    ).toEqual({ ok: true, trackedChanges: true, untrackedCopied: 2 })
    expect(normalizeWorkingTreeCarryResult({ ok: false, reason: 'too_large' })).toEqual({
      ok: false,
      reason: 'too_large'
    })
    expect(
      normalizeWorkingTreeCarryResult({ ok: false, reason: 'partially_applied', detail: 'x' })
    ).toEqual({ ok: false, reason: 'partially_applied', detail: 'x' })
    expect(normalizeWorkingTreeCarryResult({ ok: false, reason: 'nope' })).toBeNull()
    expect(normalizeWorkingTreeCarryResult({ ok: true })).toBeNull()
    expect(normalizeWorkingTreeCarryResult(null)).toBeNull()
  })
})
