import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { gitStreamStdout } from '../../command-runner/git-stream-stdout'
import type { GitStreamOptions } from '../../command-runner/git-stream-stdout'
import { DEFAULT_GIT_MAX_BUFFER } from '../../command-runner/git-exec-options'
import type * as GitStreamStdoutModule from '../../command-runner/git-stream-stdout'
import { getStatus } from './status-read'

vi.mock('../../command-runner/git-stream-stdout', async (importOriginal) => {
  const actual = await importOriginal<typeof GitStreamStdoutModule>()
  return { ...actual, gitStreamStdout: vi.fn(actual.gitStreamStdout) }
})

let actualStreamModule: typeof GitStreamStdoutModule
let root: string
let worktree: string

beforeAll(async () => {
  actualStreamModule = await vi.importActual<typeof GitStreamStdoutModule>(
    '../../command-runner/git-stream-stdout'
  )
})

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-status-shared-links-'))
  worktree = join(root, 'worktree')
  const target = join(root, 'target')
  mkdirSync(worktree)
  mkdirSync(target)
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'no-global-config'))
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  execFileSync('git', ['init', '--quiet', '--initial-branch=main'], { cwd: worktree })
  mkdirSync(join(worktree, 'plain'))
  symlinkSync(target, join(worktree, 'docs-local'), 'junction')
  symlinkSync(target, join(worktree, 'plain', 'shared'), 'junction')
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.mocked(gitStreamStdout).mockReset()
  vi.mocked(gitStreamStdout).mockImplementation(actualStreamModule.gitStreamStdout)
  rmSync(root, { recursive: true, force: true })
})

/** Deliver stdout in pipe-sized chunks behind the same byte backstop gitStreamStdout applies. */
function streamChunks(text: string, options: GitStreamOptions): { stoppedEarly: boolean } {
  const chunkLength = 64 * 1024
  let bytes = 0
  for (let start = 0; start < text.length; start += chunkLength) {
    const chunk = text.slice(start, start + chunkLength)
    bytes += Buffer.byteLength(chunk)
    if (bytes > (options.maxBuffer ?? DEFAULT_GIT_MAX_BUFFER)) {
      throw new Error('git stdout exceeded maxBuffer.')
    }
    if (options.onStdout(chunk) === true) {
      return { stoppedEarly: true }
    }
  }
  return { stoppedEarly: false }
}

/** Git for Windows walks a junction as a directory, so its files arrive as `docs-local/<file>` rows. */
function emitWindowsGitStatus(statusLines: readonly string[]) {
  vi.mocked(gitStreamStdout).mockImplementation(async (args, options) => {
    if (args.includes('status')) {
      const text = ['# branch.oid (initial)', '# branch.head main', ...statusLines, ''].join('\n')
      return streamChunks(text, options)
    }
    return actualStreamModule.gitStreamStdout(args, options)
  })
}

describe('getStatus with shared links', () => {
  it.each([
    {
      name: 'drops the link row and the rows inside the link',
      rows: ['docs-local', 'docs-local/f1.txt', 'docs-local/a/b.txt', 'mine.txt'],
      kept: ['mine.txt']
    },
    {
      name: 'keeps rows of a configured path that is a regular directory',
      rows: ['plain/f1.txt'],
      kept: ['plain/f1.txt'],
      links: ['plain']
    },
    {
      name: 'drops rows of a real link nested in a configured regular directory',
      rows: ['plain/shared/f1.txt', 'plain/mine.txt'],
      kept: ['plain/mine.txt'],
      links: ['plain', 'plain/shared']
    }
  ])('$name', async ({ rows, kept, links = ['docs-local'] }) => {
    emitWindowsGitStatus(rows.map((row) => `? ${row}`))

    const status = await getStatus(worktree, { includeLineStats: false, sharedLinkPaths: links })

    expect(status.entries.map((entry) => entry.path)).toEqual(kept)
  })

  it('keeps tracked changes inside a link path', async () => {
    const oid = '0'.repeat(40)
    emitWindowsGitStatus([
      `1 .M N... 100644 100644 100644 ${oid} ${oid} docs-local/f1.txt`,
      '? docs-local/f2.txt'
    ])

    const status = await getStatus(worktree, {
      includeLineStats: false,
      sharedLinkPaths: ['docs-local']
    })

    expect(status.entries.map((entry) => `${entry.area} ${entry.path}`)).toEqual([
      'unstaged docs-local/f1.txt'
    ])
  })

  it('lists a user file past a capped run of rows inside the link', async () => {
    const linkRows = Array.from({ length: 5 }, (_, index) => `? docs-local/f${index}.txt`)
    emitWindowsGitStatus([...linkRows, '? src/new.ts'])

    const status = await getStatus(worktree, {
      includeLineStats: false,
      limit: 2,
      sharedLinkPaths: ['docs-local']
    })

    expect(status.entries.map((entry) => entry.path)).toEqual(['src/new.ts'])
    expect(status.didHitLimit).toBeUndefined()
  })

  it('lists a user file after more link rows than the stdout budget', async () => {
    const linkRow = `? docs-local/${'d/'.repeat(40)}file`
    const linkRows = Array.from(
      { length: Math.ceil(DEFAULT_GIT_MAX_BUFFER / linkRow.length) + 1 },
      () => linkRow
    )
    emitWindowsGitStatus([...linkRows, '? src/new.ts'])

    const status = await getStatus(worktree, {
      includeLineStats: false,
      sharedLinkPaths: ['docs-local']
    })

    expect(status.readError).toBeUndefined()
    expect(status.entries.map((entry) => entry.path)).toEqual(['src/new.ts'])
  })

  it('still fails a read whose kept rows exceed the stdout budget', async () => {
    const ignoredRow = `! build/${'d/'.repeat(40)}file`
    emitWindowsGitStatus(
      Array.from(
        { length: Math.ceil(DEFAULT_GIT_MAX_BUFFER / ignoredRow.length) + 1 },
        () => ignoredRow
      )
    )

    const status = await getStatus(worktree, {
      includeLineStats: false,
      includeIgnored: true,
      sharedLinkPaths: ['docs-local']
    })

    expect(status.readError).toContain('exceeded maxBuffer')
  })

  // Real `ls-files` expands the collapsed rows; it would list the POSIX symlink unless excluded.
  // A `-uall` rescan would return the faked collapsed rows, so they would show up in the result.
  it.each([
    {
      name: 'expands a collapsed directory without walking its nested link',
      statusRows: ['? docs-local/', '? plain/'],
      files: ['plain/mine.txt'],
      kept: ['plain/mine.txt']
    },
    {
      name: 'drops a collapsed directory that holds only a link',
      statusRows: ['? plain/'],
      files: [],
      kept: []
    }
  ])('$name', async ({ statusRows, files, kept }) => {
    execFileSync('git', ['config', 'core.untrackedCache', 'true'], { cwd: worktree })
    for (const file of files) {
      writeFileSync(join(worktree, file), 'new\n')
    }
    emitWindowsGitStatus(statusRows)

    const status = await getStatus(worktree, {
      includeLineStats: false,
      sharedLinkPaths: ['docs-local', 'plain/shared']
    })

    expect(status.entries.map((entry) => entry.path)).toEqual(kept)
  })
})
