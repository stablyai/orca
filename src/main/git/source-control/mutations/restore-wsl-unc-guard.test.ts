import type * as FsPromises from 'node:fs/promises'
import { beforeEach, expect, it, vi } from 'vitest'
import type { GitExecOptions } from '../../command-runner/git-exec-options'
import { bulkDiscardChanges, discardChanges } from './discard-changes'

const repo = '//wsl.localhost/Ubuntu/home/user/repo'
const lookups: string[] = []

vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof FsPromises>()),
  lstat: async (file: string) => {
    lookups.push(file)
    return { isDirectory: () => true }
  },
  readdir: async () => [{ name: 'draft.md', isDirectory: () => false }]
}))

vi.mock('../../command-runner/git-exec-file', () => ({
  gitExecFileAsync: async (args: string[], options: GitExecOptions) => {
    if (args[0] === 'ls-files') {
      const name = args.includes(':(literal)example')
        ? 'example/notes\\draft.md'
        : 'example/notes?.md'
      return { stdout: `100644 abcdef 0\t${name}\0`, stderr: '' }
    }
    if (args[0] === 'restore') {
      await options.beforeStart?.()
    }
    throw new Error(`Git command must not run in this test: ${args[0]}`)
  }
}))

beforeEach(() => {
  lookups.length = 0
})

it('checks the mapped WSL UNC name before restoring a tracked file', async () => {
  await expect(discardChanges(repo, 'example/notes?.md')).rejects.toThrow('is in the way')
  expect(lookups).toEqual([`${repo}/example`, `${repo}/example/notes.md`])
})

it('refuses bulk restore over a mapped literal backslash name from the index', async () => {
  await expect(bulkDiscardChanges(repo, ['example'])).rejects.toThrow('is in the way')
  expect(lookups).toEqual([`${repo}/example`, `${repo}/example/notesdraft.md`])
})
