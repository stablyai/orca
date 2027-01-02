import { expect, it } from 'vitest'
import { listPluginWorkspaces } from './plugin-host-workspace-list'

const rows = (path: string, hostId = 'local') => ({
  'worktree.list': {
    worktrees: [
      { id: `r1::${path}`, instanceId: 'i1', repoId: 'r1', displayName: 'app', path, hostId }
    ]
  },
  'repo.list': { repos: [{ id: 'r1', kind: 'git', displayName: 'app' }] },
  'folderWorkspace.list': {
    folderWorkspaces: [{ id: 'f1', name: 'group', folderPath: '/home/u/g' }]
  }
})
const answer = (answers: Record<string, unknown>, method: string) => answers[method]

it('lists running WSL hosts under their own host, and never asks a stopped one', async () => {
  const asked = new Set<string>()
  const onHosts: Record<string, Record<string, unknown>> = {
    'wsl:Ubuntu': rows('/home/u/app'),
    'wsl:Old': { ...rows('/home/u/app'), 'worktree.list': { worktrees: 'unreadable' } }
  }
  // A row the move left behind here names the host too; the host's own answer replaces it.
  const here = {
    ...rows('/home/u/app', 'runtime:wsl%3AUbuntu'),
    'folderWorkspace.list': { folderWorkspaces: [] }
  }

  const result = await listPluginWorkspaces(
    async (method) => answer(here, method),
    false,
    undefined,
    {
      hosts: {
        list: async () => [
          { environmentId: 'wsl:Ubuntu', running: true },
          { environmentId: 'wsl:Old', running: true },
          { environmentId: 'wsl:Stopped', running: false }
        ],
        movedTo: async () => null,
        call: async (environmentId, method) => {
          asked.add(environmentId)
          return answer(onHosts[environmentId], method)
        }
      }
    }
  )

  expect(result.workspaces.map(({ id, hostId, path }) => [id, hostId, path])).toEqual([
    ['identity:wt2:runtime%3Awsl%253AUbuntu:i1', 'runtime:wsl%3AUbuntu', '/home/u/app'],
    ['identity:wt2:runtime%3Awsl%253AUbuntu:folder%3Af1', 'runtime:wsl%3AUbuntu', '/home/u/g']
  ])
  expect(result.skippedHosts).toEqual([
    { hostId: 'runtime:wsl%3AOld', reason: 'error' },
    { hostId: 'runtime:wsl%3AStopped', reason: 'offline' }
  ])
  expect([...asked]).toEqual(['wsl:Ubuntu', 'wsl:Old'])
})
