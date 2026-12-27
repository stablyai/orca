// Real Git, stopped before and after each of its steps, as a crash would.
import { execFile } from 'node:child_process'
import type * as FsPromises from 'node:fs/promises'
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isThere } from './distro-worktree-move-check'
import {
  isBranchMoved,
  moveBranchToTarget,
  putBranchBack,
  unlockTarget
} from './distro-worktree-move-git'

const crash = vi.hoisted(() => {
  const held: {
    atRemovalOf: string | null
    inUse: { path: string; save: () => Promise<void> } | null
    afterRemoval: (() => Promise<void>) | null
  } = { atRemovalOf: null, inUse: null, afterRemoval: null }
  return held
})
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof FsPromises>()
  const removing = async (path: unknown, remove: () => Promise<void>): Promise<void> => {
    if (path === crash.atRemovalOf) {
      throw new Error('crash')
    }
    const { inUse, afterRemoval } = crash
    if (path === inUse?.path) {
      crash.inUse = null
      await inUse?.save()
      throw Object.assign(new Error('in use'), { code: 'EBUSY' })
    }
    await remove()
    crash.afterRemoval = null
    await afterRemoval?.()
  }
  const rm: typeof fs.rm = (path, options) => removing(path, () => fs.rm(path, options))
  const unlink: typeof fs.unlink = (path) => removing(path, () => fs.unlink(path))
  return { ...fs, rm, unlink }
})

const run = promisify(execFile)
const BRANCH = 'refs/heads/feat'

let root: string
let move: Parameters<typeof moveBranchToTarget>[1]
let old: string

const git = async (args: string[], cwd: string): Promise<string> =>
  (
    await run('git', args, {
      cwd,
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: join(root, 'gitconfig'),
        GIT_CONFIG_NOSYSTEM: '1'
      }
    })
  ).stdout
const headRef = async (folder: string): Promise<string> =>
  (await git(['rev-parse', '--symbolic-full-name', 'HEAD'], folder)).trim()
const commitOf = async (folder: string): Promise<string> =>
  (await git(['rev-parse', 'HEAD'], folder)).trim()
const recoverBranchMove = async (runGit: typeof git, moving: typeof move): Promise<string> =>
  (await isBranchMoved(runGit, moving)) ? 'finished' : putBranchBack(runGit, moving)
const isLocked = (): Promise<boolean> => isThere(join(move.entry, 'locked'))

const setUp = async (): Promise<void> => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'distro-move-')))
  const repoPath = join(root, 'app')
  old = join(root, 'home', 'feat')
  await writeFile(join(root, 'gitconfig'), '[user]\n\tname = t\n\temail = t@example.com\n')
  await git(['init', '-q', '-b', 'main', repoPath], root)
  await writeFile(join(repoPath, '.gitignore'), '.env\n')
  await writeFile(join(repoPath, 'a.txt'), 'a')
  await git(['add', '-A'], repoPath)
  await git(['commit', '-qm', 'first'], repoPath)
  await git(['worktree', 'add', '-q', '-b', 'feat', old], repoPath)
  await git(['commit', '-q', '--allow-empty', '-m', 'only on feat'], old)
  await writeFile(join(old, '.env'), 'SECRET=1')
  move = {
    repoPath,
    migrationId: 'm1',
    entry: join(repoPath, '.git', 'worktrees', 'feat'),
    targetPath: join(root, 'windows', 'feat'),
    branch: BRANCH,
    commit: await commitOf(old)
  }
}
const cleanUp = (): Promise<void> => rm(root, { recursive: true, force: true })

const expectOldFolderIntact = async (): Promise<void> => {
  expect(await commitOf(old)).toBe(move.commit)
  expect(await git(['status', '--porcelain'], old)).toBe('')
  expect(await readFile(join(old, '.env'), 'utf8')).toBe('SECRET=1')
}

describe.skipIf(process.platform === 'win32')('moving a branch to a new folder', () => {
  beforeEach(setUp)
  afterEach(cleanUp)

  it('gives the new folder the branch and leaves the old one at its commit', async () => {
    await moveBranchToTarget(git, move)
    expect(await headRef(move.targetPath)).toBe(BRANCH)
    expect(await commitOf(move.targetPath)).toBe(move.commit)
    expect(await headRef(old)).toBe('HEAD')
    expect(await isLocked()).toBe(true)
    await expectOldFolderIntact()
    expect(await recoverBranchMove(git, move)).toBe('finished')
    await unlockTarget(move)
    await git(['worktree', 'remove', move.targetPath], move.repoPath)
  })

  it('leaves the branch in exactly one folder wherever it is stopped', async () => {
    let steps = 0
    await moveBranchToTarget(async (args, cwd) => {
      steps += 1
      return git(args, cwd)
    }, move)
    const outcomes = new Set<string>()
    for (const when of ['before', 'after'] as const) {
      for (let last = 1; last <= steps; last += 1) {
        await cleanUp()
        await setUp()
        let step = 0
        const crashing: typeof git = async (args, cwd) => {
          step += 1
          if (step === last && when === 'before') {
            throw new Error('crash')
          }
          const output = await git(args, cwd)
          if (step === last) {
            throw new Error('crash')
          }
          return output
        }
        await expect(moveBranchToTarget(crashing, move)).rejects.toThrow('crash')
        const outcome = await recoverBranchMove(git, move)
        outcomes.add(outcome)
        const isFinished = outcome === 'finished'
        expect([when, last, await headRef(old)]).toEqual([when, last, isFinished ? 'HEAD' : BRANCH])
        expect(await isThere(move.targetPath)).toBe(isFinished)
        expect(await isLocked()).toBe(isFinished)
        await expectOldFolderIntact()
        expect(await recoverBranchMove(git, move)).toBe(outcome)
      }
    }
    expect([...outcomes].toSorted()).toEqual(['finished', 'put-back'])
  })

  const killCheckoutHalfway = async (): Promise<void> => {
    await moveBranchToTarget(git, move)
    const record = join(move.repoPath, '.git', 'worktrees', 'feat1')
    await rm(join(record, 'index'))
    await rm(join(move.targetPath, 'a.txt'))
  }

  it('puts the branch back also when the recovery itself is stopped, at any step', async () => {
    for (let last = 1, isDone = false; !isDone; last += 1) {
      await cleanUp()
      await setUp()
      await killCheckoutHalfway()
      let step = 0
      isDone = await recoverBranchMove(async (args, cwd) => {
        const output = await git(args, cwd)
        step += 1
        if (step === last) {
          throw new Error('crash')
        }
        return output
      }, move).then(
        () => true,
        () => false
      )
      expect([last, await recoverBranchMove(git, move)]).toEqual([last, 'put-back'])
      expect(await headRef(old)).toBe(BRANCH)
      await expectOldFolderIntact()
    }
  })

  it.each([
    ['its record', ['feat1', 'gitdir'], 0o644],
    ['the folder of records', [], 0o755]
  ] as const)('decides nothing while %s can not be read', async (_name, parts, mode) => {
    await moveBranchToTarget(git, move)
    const unread = join(move.repoPath, '.git', 'worktrees', ...parts)
    await chmod(unread, parts.length > 0 ? 0o000 : 0o311)
    try {
      await expect(recoverBranchMove(git, move)).rejects.toThrow('EACCES')
    } finally {
      await chmod(unread, mode)
    }
    expect(await headRef(old)).toBe('HEAD')
    expect(await isLocked()).toBe(true)
    expect(await recoverBranchMove(git, move)).toBe('finished')
  })

  it('takes back a checkout that was killed halfway', async () => {
    await killCheckoutHalfway()
    expect(await recoverBranchMove(git, move)).toBe('put-back')
    expect(await headRef(old)).toBe(BRANCH)
    expect(await isThere(move.targetPath)).toBe(false)
  })

  const allFiles = ['.git', '.gitignore', 'a.txt']
  it.each<[string, { folder: string[] | 'gone'; record: string[] }]>([
    ['a removal was cut off halfway', { folder: ['a.txt'], record: [] }],
    ['a removal took its .git', { folder: ['.git'], record: [] }],
    ['a removal took all its files', { folder: allFiles, record: [] }],
    ['the user deleted it', { folder: 'gone', record: [] }],
    ['it never got an index or lost its .git', { folder: ['.git'], record: ['index'] }],
    [
      'Git was killed before it wrote HEAD',
      { folder: allFiles, record: ['HEAD', 'ORIG_HEAD', 'commondir', 'index', 'logs', 'refs'] }
    ]
  ])('goes back when the new folder is broken: %s', async (_name, missing) => {
    await moveBranchToTarget(git, move)
    const record = join(move.repoPath, '.git', 'worktrees', 'feat1')
    const folders = missing.folder === 'gone' ? [''] : missing.folder
    for (const path of [
      ...folders.map((name) => join(move.targetPath, name)),
      ...missing.record.map((name) => join(record, name))
    ]) {
      await rm(path, { recursive: true, force: true })
    }
    expect(await recoverBranchMove(git, move)).toBe('put-back')
    expect(await headRef(old)).toBe(BRANCH)
    expect(await isThere(move.targetPath)).toBe(false)
    expect(await isThere(record)).toBe(false)
    await expectOldFolderIntact()
  })

  it('leaves the new path free when it stops just before the record is gone', async () => {
    await moveBranchToTarget(git, move)
    crash.atRemovalOf = join(move.repoPath, '.git', 'worktrees', 'feat1')
    await expect(putBranchBack(git, move)).rejects.toThrow('crash')
    crash.atRemovalOf = null
    await git(['worktree', 'add', '-q', '--detach', move.targetPath], move.repoPath)
    expect(await putBranchBack(git, move)).toBe('put-back')
    expect(await headRef(old)).toBe(BRANCH)
    expect(await isThere(move.targetPath)).toBe(true)
  })

  it('keeps a file of the user in a new folder that Git never gave a HEAD', async () => {
    await moveBranchToTarget(git, move)
    const record = join(move.repoPath, '.git', 'worktrees', 'feat1')
    for (const name of ['HEAD', 'commondir', 'index']) {
      await rm(join(record, name))
    }
    const notes = join(move.targetPath, 'notes.txt')
    await writeFile(notes, 'mine')
    expect(await recoverBranchMove(git, move)).toBe('kept-new-folder')
    expect(await headRef(old)).toBe(BRANCH)
    expect(await readFile(notes, 'utf8')).toBe('mine')
  })

  it('puts a finished move back too, and removes the new folder', async () => {
    await moveBranchToTarget(git, move)
    expect(await putBranchBack(git, move)).toBe('put-back')
    expect(await headRef(old)).toBe(BRANCH)
    expect(await isLocked()).toBe(false)
    expect(await isThere(move.targetPath)).toBe(false)
    await expectOldFolderIntact()
  })

  it('keeps an ignored file someone made in the new folder when it goes back', async () => {
    await moveBranchToTarget(git, move)
    await writeFile(join(move.targetPath, '.env'), 'NEW=1')
    expect(await putBranchBack(git, move)).toBe('kept-new-folder')
    expect(await headRef(old)).toBe(BRANCH)
    expect(await readFile(join(move.targetPath, '.env'), 'utf8')).toBe('NEW=1')
  })

  // Another app saves while the undo waits for Git, already deletes, or waits for a file in use.
  it.each(['status', 'ls-tree', 'removal', 'lock'] as const)(
    'keeps what another app saves during the undo, at its %s',
    async (moment) => {
      await writeFile(join(old, 'z.txt'), 'z')
      await git(['add', 'z.txt'], old)
      await git(['commit', '-qm', 'z'], old)
      move = { ...move, commit: await commitOf(old) }
      await moveBranchToTarget(git, move)
      const saved = {
        'z.txt': 'Z',
        ...((moment === 'ls-tree' || moment === 'removal') && {
          'notes.txt': 'mine',
          'sub/deep.txt': 'mine too'
        })
      }
      const edited = join(move.targetPath, 'z.txt')
      const time = new Date('2020-01-01')
      await utimes(edited, time, time)
      const save = async (): Promise<void> => {
        await mkdir(join(move.targetPath, 'sub'), { recursive: true })
        for (const [name, text] of Object.entries(saved)) {
          await writeFile(join(move.targetPath, name), String(text))
        }
        // Same size and time as before, as some apps leave them.
        await utimes(edited, time, time)
      }
      const savingGit: typeof git = async (args, cwd) => {
        const output = await git(args, cwd)
        if (args[0] === moment) {
          await save()
        }
        return output
      }
      if (moment === 'removal') {
        crash.afterRemoval = save
      }
      if (moment === 'lock') {
        crash.inUse = { path: edited, save }
      }
      const outcome = await putBranchBack(savingGit, move)
      Object.assign(crash, { inUse: null, afterRemoval: null })
      for (const [name, text] of Object.entries(saved)) {
        expect(await readFile(join(move.targetPath, name), 'utf8')).toBe(text)
      }
      expect(outcome).toBe('kept-new-folder')
      // Still a worktree of the repo, so Git shows and can remove it.
      expect(await headRef(move.targetPath)).toBe('HEAD')
      expect(await headRef(old)).toBe(BRANCH)
    }
  )

  it('keeps a file someone put into a checkout that was killed halfway', async () => {
    await killCheckoutHalfway()
    const notes = join(move.targetPath, 'sub', 'notes.txt')
    await mkdir(join(move.targetPath, 'sub'))
    await writeFile(notes, 'mine')
    expect(await recoverBranchMove(git, move)).toBe('kept-new-folder')
    expect(await headRef(old)).toBe(BRANCH)
    expect(await readFile(notes, 'utf8')).toBe('mine')
  })

  it.each([
    ['typed into', 'typed since', 'a.txt'],
    ['without a change but with Windows line ends', 'a\r\nb\r\n', null]
  ])('knows a file of a half-made checkout %s', async (_name, text, kept) => {
    await writeFile(join(old, 'a.txt'), 'a\nb\n')
    await git(['commit', '-qam', 'lines'], old)
    move = { ...move, commit: await commitOf(old) }
    await killCheckoutHalfway()
    await writeFile(join(move.targetPath, 'a.txt'), text)
    expect(await recoverBranchMove(git, move)).toBe(kept ? 'kept-new-folder' : 'put-back')
    expect(await headRef(old)).toBe(BRANCH)
    expect(await isThere(join(move.targetPath, 'a.txt'))).toBe(kept !== null)
  })

  it('neither removes nor counts a checkout someone else made in the new folder', async () => {
    await git(['worktree', 'add', '-q', '--detach', move.targetPath, move.commit], move.repoPath)
    await expect(moveBranchToTarget(git, move)).rejects.toThrow('already exists')
    expect(await recoverBranchMove(git, move)).toBe('put-back')
    expect(await headRef(old)).toBe(BRANCH)
    expect(await headRef(move.targetPath)).toBe('HEAD')
    expect(await isThere(join(move.targetPath, 'a.txt'))).toBe(true)
  })

  it('does not take the branch back from a folder someone else checked it out in', async () => {
    await git(['update-ref', '--no-deref', 'HEAD', move.commit], old)
    await git(['worktree', 'add', '-q', move.targetPath, 'feat'], move.repoPath)
    expect(await recoverBranchMove(git, move)).toBe('left')
    expect(await headRef(old)).toBe('HEAD')
    expect(await headRef(move.targetPath)).toBe(BRANCH)
  })

  it('leaves another branch in the new folder attached', async () => {
    await moveBranchToTarget(git, move)
    await git(['checkout', '-q', '-b', 'mine'], move.targetPath)
    expect(await recoverBranchMove(git, move)).toBe('kept-new-folder')
    expect(await headRef(old)).toBe(BRANCH)
    expect(await headRef(move.targetPath)).toBe('refs/heads/mine')
  })

  it('refuses a detached HEAD that moved on since the check', async () => {
    await git(['checkout', '-q', '--detach'], old)
    await git(['commit', '-q', '--allow-empty', '-m', 'since'], old)
    await expect(moveBranchToTarget(git, { ...move, branch: null })).rejects.toThrow(
      'distro_worktree_branch_changed'
    )
    expect(await isThere(move.targetPath)).toBe(false)
  })

  it('never deletes a new folder whose files differ, and still puts the branch back', async () => {
    await moveBranchToTarget(git, move)
    await writeFile(join(move.targetPath, 'a.txt'), 'typed since')
    expect(await recoverBranchMove(git, move)).toBe('kept-new-folder')
    expect(await headRef(old)).toBe(BRANCH)
    expect(await headRef(move.targetPath)).toBe('HEAD')
    expect(await readFile(join(move.targetPath, 'a.txt'), 'utf8')).toBe('typed since')
  })

  it.each(['old', 'new'] as const)(
    'touches nothing once the %s folder has a commit',
    async (side) => {
      await moveBranchToTarget(git, move)
      const folder = side === 'old' ? old : move.targetPath
      await git(['commit', '-q', '--allow-empty', '-m', 'since'], folder)
      if (side === 'old') {
        await git(['worktree', 'remove', '-f', '-f', move.targetPath], move.repoPath)
      }
      const before = await commitOf(folder)
      expect(await recoverBranchMove(git, move)).toBe('left')
      expect(await commitOf(folder)).toBe(before)
      expect(await headRef(old)).toBe('HEAD')
      expect(await isLocked()).toBe(false)
    }
  )

  it('does not give back a branch that points elsewhere now', async () => {
    await moveBranchToTarget(git, move)
    await git(['worktree', 'remove', '-f', '-f', move.targetPath], move.repoPath)
    await git(['branch', '-f', 'feat', 'main'], move.repoPath)
    expect(await recoverBranchMove(git, move)).toBe('left')
    expect(await commitOf(old)).toBe(move.commit)
  })

  it('refuses when the old folder got a commit or another branch since the check', async () => {
    await git(['commit', '-q', '--allow-empty', '-m', 'since'], old)
    await expect(moveBranchToTarget(git, move)).rejects.toThrow()
    expect(await headRef(old)).toBe(BRANCH)
    await git(['checkout', '-q', '-b', 'other'], old)
    await expect(moveBranchToTarget(git, move)).rejects.toThrow('distro_worktree_branch_changed')
    expect(await headRef(old)).toBe('refs/heads/other')
    expect(await isThere(move.targetPath)).toBe(false)
  })

  it('moves a detached HEAD, and keeps a lock the user set', async () => {
    await git(['checkout', '-q', '--detach'], old)
    await writeFile(join(move.entry, 'locked'), 'mine')
    move = { ...move, branch: null }
    await moveBranchToTarget(git, move)
    expect(await headRef(move.targetPath)).toBe('HEAD')
    expect(await commitOf(move.targetPath)).toBe(move.commit)
    await rm(join(move.repoPath, '.git', 'worktrees', 'feat1', 'index'))
    expect(await recoverBranchMove(git, move)).toBe('put-back')
    expect(await readFile(join(move.entry, 'locked'), 'utf8')).toBe('mine')
  })
})
