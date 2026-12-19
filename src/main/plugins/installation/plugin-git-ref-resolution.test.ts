import { afterEach, expect, it, vi } from 'vitest'
import { GitCommandTimeoutError } from '../../../shared/git/commands/git-command-timeout'
import type * as PluginGitRepository from './plugin-git-repository'

const runPluginGit = vi.hoisted(() => vi.fn<() => Promise<string>>())

vi.mock('./plugin-git-repository', async (importOriginal) => ({
  ...(await importOriginal<typeof PluginGitRepository>()),
  runPluginGit
}))

const { resolvePluginGitRefCommit } = await import('./plugin-git-ref-resolution')

afterEach(() => {
  vi.clearAllMocks()
})

it('rethrows GitCommandTimeoutError instead of falling back to a full clone', async () => {
  runPluginGit.mockRejectedValueOnce(new GitCommandTimeoutError(120_000))
  await expect(
    resolvePluginGitRefCommit({ url: 'https://git.example.com/acme/catalog.git', ref: 'main' })
  ).rejects.toBeInstanceOf(GitCommandTimeoutError)
})

it('rethrows AbortError instead of falling back to a full clone', async () => {
  const abortError = new Error('The operation was aborted.')
  abortError.name = 'AbortError'
  runPluginGit.mockRejectedValueOnce(abortError)
  await expect(
    resolvePluginGitRefCommit({ url: 'https://git.example.com/acme/catalog.git', ref: 'main' })
  ).rejects.toMatchObject({ name: 'AbortError' })
})

it('still returns null on non-timeout git failures so callers can fall back', async () => {
  runPluginGit.mockRejectedValueOnce(new Error('fatal: unable to access remote ref'))
  await expect(
    resolvePluginGitRefCommit({ url: 'https://git.example.com/acme/catalog.git', ref: 'main' })
  ).resolves.toBeNull()
})
