// Real Git proves what a deletion that fails halfway leaves behind, and that the next one finishes.
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as FileSystem from '../../../filesystem/asar-transparent-fs'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'

const held = vi.hoisted(() => ({ file: '', onFailure: () => {} }))
vi.mock('../../../filesystem/asar-transparent-fs', async (original) => {
  const real = await original<typeof FileSystem>()
  return {
    ...real,
    // A program that loaded the file: it can be renamed but not deleted.
    rm: async (path: string, options: object) => {
      if (held.file && path.endsWith(held.file)) {
        held.onFailure()
        throw Object.assign(new Error('EPERM'), { code: 'EPERM', syscall: 'unlink', path })
      }
      await real.rm(path, options)
    }
  }
})

import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { removeWindowsCheckout } from './windows-worktree-removal'

installRealWorkerThreadChildProcesses()

let scratch = ''
let repo = ''
let checkout = ''
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' })

beforeEach(() => {
  // Git records the long form of a short Windows temp path such as RUNNER~1.
  scratch = realpathSync.native(mkdtempSync(join(tmpdir(), 'orca-half-deleted-')))
  repo = join(scratch, 'repo')
  checkout = join(scratch, 'feature')
  mkdirSync(join(repo, 'src'), { recursive: true })
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'config', 'user.email', 'removal@example.invalid')
  git(repo, 'config', 'user.name', 'Worktree Removal')
  writeFileSync(join(repo, '.gitignore'), 'addon.node\n')
  writeFileSync(join(repo, 'a.txt'), 'a\n')
  writeFileSync(join(repo, 'src', 'b.txt'), 'b\n')
  git(repo, 'add', '-A')
  git(repo, 'commit', '-qm', 'base')
  git(repo, 'worktree', 'add', '-q', '-b', 'feature', checkout)
  writeFileSync(join(checkout, 'addon.node'), 'loaded')
  held.file = 'addon.node'
  held.onFailure = () => {}
})

afterEach(async () => {
  held.file = ''
  await removeTree(scratch)
})

// Each step starts Git several times, which is slow on Windows runners.
it(
  'restores the tracked files after a failed deletion, so the next one finishes',
  { timeout: 60_000 },
  async () => {
    await expect(removeWindowsCheckout(repo, checkout, false, {})).rejects.toThrow('addon.node')

    expect(git(checkout, 'status', '--porcelain')).toBe('')
    expect(readFileSync(join(checkout, 'src', 'b.txt'), 'utf8').trim()).toBe('b')

    held.file = ''
    await removeWindowsCheckout(repo, checkout, false, {})
    expect(existsSync(checkout)).toBe(false)
  }
)

// Only Windows repeats a pass.
it.runIf(process.platform === 'win32')(
  'deletes a clean checkout in one call when a file was held only for the first pass',
  { timeout: 60_000 },
  async () => {
    held.onFailure = () => {
      held.file = ''
    }
    await removeWindowsCheckout(repo, checkout, false, {})
    expect(existsSync(checkout)).toBe(false)
  }
)

// Each step starts Git several times, which is slow on Windows runners.
it(
  'keeps what the user saved while the deletion was failing and refuses the next one',
  { timeout: 60_000 },
  async () => {
    held.onFailure = () => {
      held.onFailure = () => {}
      setTimeout(() => {
        writeFileSync(join(checkout, 'a.txt'), 'edited meanwhile\n')
        writeFileSync(join(checkout, 'new.txt'), 'new\n')
      }, 50)
    }
    await expect(removeWindowsCheckout(repo, checkout, false, {})).rejects.toThrow()
    await vi.waitFor(() => expect(existsSync(join(checkout, 'new.txt'))).toBe(true))

    held.file = ''
    await expect(removeWindowsCheckout(repo, checkout, false, {})).rejects.toThrow(
      'uncommitted or untracked changes'
    )
    expect(readFileSync(join(checkout, 'a.txt'), 'utf8')).toBe('edited meanwhile\n')
    expect(readFileSync(join(checkout, 'new.txt'), 'utf8')).toBe('new\n')
  }
)

// Each step starts Git several times, which is slow on Windows runners.
it.each(['--assume-unchanged', '--skip-worktree'])(
  'does not pass the committed version off as an edit hidden by %s',
  { timeout: 60_000 },
  async (flag) => {
    git(checkout, 'update-index', flag, 'a.txt')
    writeFileSync(join(checkout, 'a.txt'), 'local edit\n')

    await expect(removeWindowsCheckout(repo, checkout, false, {})).rejects.toThrow(
      'could not put all of them back'
    )

    expect(existsSync(join(checkout, 'a.txt'))).toBe(false)
    expect(existsSync(join(checkout, 'src', 'b.txt'))).toBe(true)
  }
)

// Each step starts Git several times, which is slow on Windows runners.
it(
  'writes nothing into another checkout that took over the path while the deletion was failing',
  { timeout: 60_000 },
  async () => {
    const other = join(scratch, 'other')
    git(repo, 'worktree', 'add', '-q', '-b', 'other', other)
    held.onFailure = () => renameSync(join(other, '.git'), join(checkout, '.git'))

    await expect(removeWindowsCheckout(repo, checkout, false, {})).rejects.toThrow('addon.node')

    expect(readdirSync(checkout).sort()).toEqual(['.git', 'addon.node'])
  }
)
