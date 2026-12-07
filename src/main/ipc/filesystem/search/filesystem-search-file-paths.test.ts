import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { searchQuickOpenFilePaths } from './filesystem-search-file-paths'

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

async function write(path: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true })
  await writeFile(join(root, path), 'x')
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'orca-quick-open-search-')))
  await git('init', '--quiet')
  await writeFile(join(root, '.gitignore'), '*.log\n')
  await write('src/keep.ts')
  await write('keep.log')
  await write('keep-untracked.log')
  await write('node_modules/keep/index.log')
  await write('wt/keep.log')
  await git('add', '-f', '.gitignore', 'src/keep.ts', 'keep.log', 'node_modules', 'wt')
  await git('commit', '--quiet', '-m', 'init')
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function search(includeIgnored: boolean): Promise<string[]> {
  return searchQuickOpenFilePaths(root, store, {
    includeIgnored,
    query: 'keep',
    limit: 20,
    excludePaths: [join(root, 'wt')]
  }).then((result) => result.paths.sort())
}

it('finds a tracked file that matches .gitignore while ignored files are hidden', async () => {
  expect(await search(false)).toEqual(['keep.log', 'src/keep.ts'])
})

it('finds untracked ignored files too once ignored files are shown', async () => {
  expect(await search(true)).toEqual(['keep-untracked.log', 'keep.log', 'src/keep.ts'])
})
