import { mkdir, mkdtemp, realpath, rename, symlink } from 'node:fs/promises'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTree } from '../../../shared/file-write/windows-transient-lock-removal'
import type * as GitExecFile from '../../git/command-runner/git-exec-file'
import { checkoutRegistrationAfterTrash } from './worktree-registration-after-trash'

type ListingSeam = (options: { signal?: AbortSignal }) => Promise<{ stdout: Buffer }>

const seams: {
  listing?: ListingSeam
  /** Return undefined to pass through to the real realpath. */
  realpath?: (path: string) => Promise<string> | undefined
} = vi.hoisted(() => ({}))

vi.mock('../../git/command-runner/git-exec-file', async (importOriginal) => {
  const actual = await importOriginal<typeof GitExecFile>()
  return {
    ...actual,
    gitExecFileAsyncBuffer: (
      args: Parameters<typeof actual.gitExecFileAsyncBuffer>[0],
      options: Parameters<typeof actual.gitExecFileAsyncBuffer>[1]
    ) => (seams.listing ? seams.listing(options) : actual.gitExecFileAsyncBuffer(args, options))
  }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const hooked = (path: string) => seams.realpath?.(path) ?? actual.realpath(path)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the code under test only calls realpath(path) with a string path and no options.
  const hookedRealpath = hooked as typeof actual.realpath
  return { ...actual, default: { ...actual, realpath: hookedRealpath }, realpath: hookedRealpath }
})

const HEAD = 'a'.repeat(40)

/** `git worktree list --porcelain -z` bytes for these paths, main row first. */
function listing(...paths: string[]): Buffer {
  return Buffer.from(
    paths
      .map((path, index) => `worktree ${path}\0HEAD ${HEAD}\0branch refs/heads/b${index}\0\0`)
      .join('')
  )
}

let scratch = ''
let repo = ''
let other = ''
let vacated = ''

function answer(stdout: Buffer): void {
  seams.listing = async () => ({ stdout })
}

function check(record = { repoPath: repo, worktreePath: vacated }, signal?: AbortSignal) {
  return checkoutRegistrationAfterTrash(record, signal ? { signal } : {})
}

beforeEach(async () => {
  scratch = await realpath(await mkdtemp(join(tmpdir(), 'orca-registration-after-trash-')))
  repo = join(scratch, 'repo')
  other = join(scratch, 'other')
  vacated = join(scratch, 'checkout')
  await mkdir(join(repo, '.git'), { recursive: true })
  await mkdir(other)
  answer(listing(repo, other))
})

afterEach(async () => {
  seams.listing = undefined
  seams.realpath = undefined
  vi.useRealTimers()
  await removeTree(scratch)
})

describe('checkoutRegistrationAfterTrash', () => {
  it('is absent when a certified listing names nothing that can be the vacated path', async () => {
    expect(await check()).toBe('absent')
  })

  it('is registered when Git lists the vacated path, even past the identity entry cap', async () => {
    const many = Array.from({ length: 600 }, (_, index) => join(scratch, `w${index}`))
    answer(listing(repo, ...many, vacated))
    expect(await check()).toBe('registered')
  })

  it('keeps the path when a listed sibling differs from the vacated path only by case', async () => {
    // Windows path comparison folds case, so the listing names the vacated path outright. Elsewhere,
    // case-insensitive volumes resolve both spellings to one directory and case-sensitive ones see a
    // missing path whose folded spelling collides with an existing one; neither proves a different place.
    const sibling = join(scratch, 'api')
    await mkdir(sibling)
    answer(listing(repo, sibling))
    expect(await check({ repoPath: repo, worktreePath: join(scratch, 'API') })).toBe(
      process.platform === 'win32' ? 'registered' : 'unknown'
    )
  })

  it('is unknown when the vacated path and a listed path are NFC and NFD spellings of one directory', async () => {
    const decomposed = join(scratch, 'cafe\u0301')
    await mkdir(decomposed)
    answer(listing(repo, decomposed))
    expect(await check({ repoPath: repo, worktreePath: join(scratch, 'caf\u00e9') })).toBe(
      'unknown'
    )
  })

  // Real symlinks need a privilege unprivileged Windows runners lack, as elsewhere in this repo.
  it.skipIf(process.platform === 'win32')(
    'is unknown when a listed path reaches the vacated path through a symlinked parent',
    async () => {
      await mkdir(join(scratch, 'real'))
      await symlink(join(scratch, 'real'), join(scratch, 'link'))
      answer(listing(repo, join(scratch, 'link', 'checkout')))
      expect(await check({ repoPath: repo, worktreePath: join(scratch, 'real', 'checkout') })).toBe(
        'unknown'
      )
    }
  )

  it('is unknown when resolving a listed path fails with EACCES', async () => {
    seams.realpath = (path) =>
      path === other
        ? Promise.reject(Object.assign(new Error('permission denied'), { code: 'EACCES' }))
        : undefined
    expect(await check()).toBe('unknown')
  })

  it('is unknown when the vacated path is recreated while listed paths are compared', async () => {
    seams.realpath = (path) =>
      path === other ? mkdir(vacated, { recursive: true }).then(() => other) : undefined
    expect(await check()).toBe('unknown')
  })
})

/** Resolve `path` for real, then swap it for a link to `target` before identity is read with lstat. */
function swapToLinkAfterRealpath(path: string, target: string): void {
  seams.realpath = (requested) => {
    if (requested !== path) {
      return undefined
    }
    seams.realpath = undefined
    return realpath(path).then(async (resolved) => {
      await rename(path, `${path}-moved`)
      await symlink(target, path)
      return resolved
    })
  }
}

// Real symlinks need a privilege unprivileged Windows runners lack.
describe.skipIf(process.platform === 'win32')(
  'checkoutRegistrationAfterTrash symlink identity',
  () => {
    it('is unknown when the vacated path becomes a link between realpath and lstat', async () => {
      await mkdir(vacated)
      swapToLinkAfterRealpath(vacated, other)
      expect(await check()).toBe('unknown')
    })
  }
)

describe('checkoutRegistrationAfterTrash listing certification', () => {
  it('is unknown for an empty listing', async () => {
    answer(Buffer.alloc(0))
    expect(await check()).toBe('unknown')
  })

  it('is unknown when the last record is unterminated', async () => {
    answer(Buffer.from(`worktree ${repo}\0HEAD ${HEAD}\0`))
    expect(await check()).toBe('unknown')
  })

  it('is unknown when a second header could overwrite a record path', async () => {
    answer(Buffer.from(`worktree ${vacated}\0worktree ${other}\0HEAD ${HEAD}\0\0`))
    expect(await check()).toBe('unknown')
  })
})

describe('checkoutRegistrationAfterTrash time and cancellation', () => {
  it('is unknown at the deadline and aborts the Git read', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let readSignal: AbortSignal | undefined
    seams.listing = (options) => {
      readSignal = options.signal
      return new Promise(() => {})
    }
    const verdict = check()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await verdict).toBe('unknown')
    expect(readSignal?.aborted).toBe(true)
  })

  it('is unknown at the deadline when a native fs call never returns', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let reached!: () => void
    const hung = new Promise<void>((resolve) => {
      reached = resolve
    })
    seams.realpath = (path) => {
      if (path !== other) {
        return undefined
      }
      reached()
      return new Promise(() => {})
    }
    const verdict = check()
    await hung
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await verdict).toBe('unknown')
  })
})
