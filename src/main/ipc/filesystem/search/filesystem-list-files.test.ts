import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { listQuickOpenFiles } from './filesystem-list-files'

vi.mock('../access/filesystem-auth', () => ({
  resolveAuthorizedPath: async (path: string) => path
}))

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stubbed authorizer never reads the store.
const store = {} as RuntimeStore

let root: string

async function git(...args: string[]): Promise<void> {
  await gitExecFileAsync(['-c', 'user.email=t@example.test', '-c', 'user.name=t', ...args], {
    cwd: root
  })
}

async function write(path: string, text = 'x'): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true })
  await writeFile(join(root, path), text)
}

async function list(options: Parameters<typeof listQuickOpenFiles>[7]): Promise<string[]> {
  return (
    await listQuickOpenFiles(
      root,
      store,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      options
    )
  ).sort()
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'orca-quick-open-list-')))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('listQuickOpenFiles with git-ignored files hidden', () => {
  it('lists tracked files that match .gitignore and hides untracked ignored ones', async () => {
    await git('init', '--quiet')
    await write('.gitignore', '*.log\ndist/\n')
    await write('src/a.ts')
    await write('keep.log')
    await write('ignored.log')
    await write('dist/bundle.js')
    await write('dist/old name é.js')
    await write('docs/日本語 notes.log')
    await git('add', '-f', '.gitignore', 'src/a.ts', 'keep.log', 'dist/old name é.js')
    await git('add', '-f', 'docs/日本語 notes.log')
    await git('commit', '--quiet', '-m', 'init')

    expect(await list({ includeIgnored: false })).toEqual([
      '.gitignore',
      'dist/old name é.js',
      'docs/日本語 notes.log',
      'keep.log',
      'src/a.ts'
    ])
    expect(await list({ includeIgnored: true })).toEqual([
      '.gitignore',
      'dist/bundle.js',
      'dist/old name é.js',
      'docs/日本語 notes.log',
      'ignored.log',
      'keep.log',
      'src/a.ts'
    ])
  })

  it('keeps blocklisted folders and excluded worktrees out', async () => {
    await git('init', '--quiet')
    await write('.gitignore', '*.log\n')
    await write('src/a.ts')
    await write('node_modules/pkg/index.log')
    await write('.next/cache.log')
    await write('nested-wt/tracked.log')
    await write('nested-wt-sibling/tracked.log')
    await git('add', '-f', '.')
    await git('commit', '--quiet', '-m', 'init')

    const files = (
      await listQuickOpenFiles(
        root,
        store,
        [join(root, 'nested-wt')],
        undefined,
        undefined,
        undefined,
        undefined,
        {
          includeIgnored: false
        }
      )
    ).sort()

    expect(files).toEqual(['.gitignore', 'nested-wt-sibling/tracked.log', 'src/a.ts'])
  })

  it('does not list a tracked ignored file that was deleted from disk', async () => {
    await git('init', '--quiet')
    await write('.gitignore', '*.log\n')
    await write('gone.log')
    await write('src/a.ts')
    await git('add', '-f', '.gitignore', 'gone.log', 'src/a.ts')
    await git('commit', '--quiet', '-m', 'init')
    await rm(join(root, 'gone.log'))

    expect(await list({ includeIgnored: false })).toEqual(['.gitignore', 'src/a.ts'])
  })

  it('applies the name filter to tracked ignored files', async () => {
    await git('init', '--quiet')
    await write('.gitignore', '*.log\n')
    await write('keep.log')
    await write('other.log')
    await git('add', '-f', '.gitignore', 'keep.log', 'other.log')
    await git('commit', '--quiet', '-m', 'init')

    const files = await listQuickOpenFiles(
      root,
      store,
      undefined,
      undefined,
      undefined,
      undefined,
      ['keep'],
      {
        includeIgnored: false
      }
    )

    expect(files).toEqual(['keep.log'])
  })

  it('lists a plain folder the same way as before', async () => {
    await write('.gitignore', '*.log\n')
    await write('src/a.ts')
    await write('debug.log')

    expect(await list({ includeIgnored: false })).toEqual(['.gitignore', 'debug.log', 'src/a.ts'])
  })
})
