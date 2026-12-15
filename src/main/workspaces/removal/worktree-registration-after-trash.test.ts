import { mkdir, mkdtemp, realpath, rename, symlink } from 'node:fs/promises'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTree } from '../../../shared/file-write/windows-transient-lock-removal'
import type * as GitExecFile from '../../git/command-runner/git-exec-file'
import { setLocalGitRuntimeRouter } from '../../git/command-runner/host-routing/local-git-runtime-route'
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

  it('is absent when Git lists more than 512 unrelated worktrees', async () => {
    const many = Array.from({ length: 600 }, (_, index) => join(scratch, `w${index}`))
    answer(listing(repo, ...many))
    expect(await check()).toBe('absent')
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

  it.skipIf(process.platform === 'win32')(
    'is unknown when a listed path is a dangling symlink to the trashed path',
    async () => {
      const alias = join(scratch, 'alias')
      await symlink(vacated, alias)
      answer(listing(repo, alias))
      expect(await check()).toBe('unknown')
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

  it.skipIf(process.platform === 'win32')(
    'is unknown when the repo path is a link onto the recreated vacated path',
    async () => {
      await mkdir(vacated)
      const repoLink = join(scratch, 'repo-link')
      await symlink(vacated, repoLink)
      expect(await check({ repoPath: repoLink, worktreePath: vacated })).toBe('unknown')
    }
  )

  it('is unknown when the main row is an admin directory rather than a checkout', async () => {
    const adminDir = join(scratch, 'admin')
    await mkdir(adminDir)
    answer(listing(adminDir, other))
    expect(await check()).toBe('unknown')
  })

  it('is unknown when Git lists a namespaced WSL path', async () => {
    answer(listing(repo, '\\\\?\\UNC\\wsl.localhost\\Ubuntu\\home\\dev\\checkout'))
    expect(await check()).toBe('unknown')
  })

  it.runIf(process.platform === 'win32')(
    'is unknown without running Git when the project routes Git to WSL',
    async () => {
      let listed = false
      seams.listing = async () => {
        listed = true
        return { stdout: listing(repo, other) }
      }
      setLocalGitRuntimeRouter(() => 'Ubuntu')
      try {
        expect(await check({ repoPath: 'C:\\repo', worktreePath: 'C:\\checkout' })).toBe('unknown')
      } finally {
        setLocalGitRuntimeRouter(null)
      }
      expect(listed).toBe(false)
    }
  )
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
    it('is unknown when the main row checkout has a linked .git entry', async () => {
      const main = join(scratch, 'main')
      await mkdir(main)
      await symlink(join(repo, '.git'), join(main, '.git'))
      answer(listing(main, other))
      expect(await check()).toBe('unknown')
    })

    it('is unknown when the vacated path becomes a link between realpath and lstat', async () => {
      await mkdir(vacated)
      swapToLinkAfterRealpath(vacated, other)
      expect(await check()).toBe('unknown')
    })

    it('is unknown when a listed path becomes a link between realpath and lstat', async () => {
      await mkdir(vacated)
      const listed = join(scratch, 'listed')
      await mkdir(listed)
      answer(listing(repo, listed))
      swapToLinkAfterRealpath(listed, vacated)
      expect(await check()).toBe('unknown')
    })
  }
)

describe('checkoutRegistrationAfterTrash host path syntax', () => {
  const posixHost = process.platform !== 'win32'

  it.runIf(posixHost)('is unknown on POSIX for a Windows drive-rooted vacated path', async () => {
    expect(await check({ repoPath: repo, worktreePath: 'C:\\work\\checkout' })).toBe('unknown')
  })

  it.runIf(posixHost)('is unknown on POSIX for a backslash UNC repo path', async () => {
    expect(await check({ repoPath: '\\\\server\\share\\repo', worktreePath: vacated })).toBe(
      'unknown'
    )
  })

  it.runIf(posixHost)('is unknown on POSIX when Git lists Windows-spelled paths', async () => {
    answer(listing(repo, 'C:/work/other', '//server/share/other'))
    expect(await check()).toBe('unknown')
  })

  it('is unknown on Windows for POSIX-spelled paths', async () => {
    const platform = process.platform
    Object.defineProperty(process, 'platform', { value: 'win32' })
    try {
      // Explicit POSIX spellings, so this holds on every runner, not only ones whose temp dir is POSIX.
      expect(
        await check({ repoPath: '/Users/dev/repo', worktreePath: '/Users/dev/worktree' })
      ).toBe('unknown')
      answer(listing('C:\\repo', '/home/dev/other'))
      expect(await check({ repoPath: 'C:\\repo', worktreePath: 'C:\\checkout' })).toBe('unknown')
    } finally {
      Object.defineProperty(process, 'platform', { value: platform })
    }
  })
})

describe('checkoutRegistrationAfterTrash listing certification', () => {
  it('is unknown for an empty listing', async () => {
    answer(Buffer.alloc(0))
    expect(await check()).toBe('unknown')
  })

  it('is unknown when the last record is unterminated', async () => {
    answer(Buffer.from(`worktree ${repo}\0HEAD ${HEAD}\0`))
    expect(await check()).toBe('unknown')
  })

  it('is unknown when a record has no worktree header', async () => {
    answer(Buffer.from(`worktree ${repo}\0HEAD ${HEAD}\0\0HEAD ${HEAD}\0\0`))
    expect(await check()).toBe('unknown')
  })

  it('is unknown when a second header could overwrite a record path', async () => {
    answer(Buffer.from(`worktree ${vacated}\0worktree ${other}\0HEAD ${HEAD}\0\0`))
    expect(await check()).toBe('unknown')
  })

  it('is unknown when a listed path is not valid UTF-8', async () => {
    answer(
      Buffer.concat([
        listing(repo),
        Buffer.from(`worktree ${scratch}/`),
        Buffer.from([0xff]),
        Buffer.from(`\0HEAD ${HEAD}\0\0`)
      ])
    )
    expect(await check()).toBe('unknown')
  })

  it('is unknown when Git rejects -z', async () => {
    seams.listing = async () => {
      throw new Error("error: unknown switch `z'")
    }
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

  it('is unknown when the caller aborts', async () => {
    seams.listing = () => new Promise(() => {})
    const caller = new AbortController()
    const verdict = check(undefined, caller.signal)
    caller.abort()
    expect(await verdict).toBe('unknown')
  })
})
