import { expect, it, vi } from 'vitest'
import type * as RepoRemoteQueriesModule from '../../git/remotes/repo-remote-queries'
import { createLocalGitProvider } from './local-provider'

// TC-007-2 of plan DP-20261201-01: the provider hands the worktree path to the shared remote
// reader, so every plugin consumer reads the same credential-stripped answer.

const listRemoteUrls = vi.hoisted(() => vi.fn())

vi.mock('../../git/remotes/repo-remote-queries', async (importOriginal) => {
  const actual = await importOriginal<typeof RepoRemoteQueriesModule>()
  return { ...actual, listRemoteUrls }
})

it('TC-007-2 lists the remotes of the worktree Git serves', async () => {
  const remotes = [{ name: 'origin', url: 'git@github.com:org/repo.git' }]
  listRemoteUrls.mockResolvedValue(remotes)

  await expect(createLocalGitProvider().listRemoteUrls('/ws')).resolves.toEqual(remotes)
  expect(listRemoteUrls).toHaveBeenCalledWith('/ws', {})
})

it('TC-007-2 passes the WSL distro through to the remote read', async () => {
  listRemoteUrls.mockResolvedValue([])

  await createLocalGitProvider({ wslDistro: 'Ubuntu-24.04' }).listRemoteUrls('/ws')
  expect(listRemoteUrls).toHaveBeenCalledWith('/ws', { wslDistro: 'Ubuntu-24.04' })
})
