import { afterEach, describe, expect, it, vi } from 'vitest'
import { listPluginWorkspaces } from './plugin-host-workspace-list'
import type { PluginPairedRuntimeHosts } from './plugin-paired-runtime-hosts'
import type { PluginRuntimeRpc } from './plugin-host-runtime-call'

const LOCAL_ANSWERS: Record<string, unknown> = {
  'worktree.list': {
    worktrees: [
      {
        id: 'repo1::/home/me/app',
        repoId: 'repo1',
        displayName: 'app',
        path: '/home/me/app',
        branch: 'refs/heads/main',
        hostId: 'local',
        identity: { key: 'k1' }
      },
      { id: 'repo2::/srv/x', repoId: 'repo2', displayName: 'x', path: '/srv/x', hostId: 'ssh:box' }
    ],
    totalCount: 2
  },
  'repo.list': {
    repos: [
      { id: 'repo1', displayName: 'App', kind: 'git' },
      { id: 'repo2', displayName: 'X', kind: 'folder' }
    ]
  },
  'folderWorkspace.list': {
    folderWorkspaces: [
      { id: 'f1', name: 'Notes', folderPath: '/home/me/notes', executionHostId: null }
    ]
  }
}
const localCall: PluginRuntimeRpc = async (method) => LOCAL_ANSWERS[method]

// What host API 1.10 answered for LOCAL_ANSWERS.
const LOCAL_ROWS = [
  {
    id: 'identity:k1',
    kind: 'worktree',
    name: 'app',
    project: 'App',
    projectId: 'repo1',
    path: '/home/me/app',
    branch: 'main',
    hostId: 'local'
  },
  {
    id: 'repo2::/srv/x',
    kind: 'folder',
    name: 'x',
    project: 'X',
    projectId: 'repo2',
    path: '/srv/x',
    branch: null,
    hostId: 'ssh:box'
  },
  {
    id: 'folder:f1',
    kind: 'folder',
    name: 'Notes',
    project: null,
    projectId: null,
    path: '/home/me/notes',
    branch: null,
    hostId: null
  }
]

// A server holding the same repoId::path as this machine, and a project-group folder.
const SERVER_ANSWERS: Record<string, unknown> = {
  'worktree.list': {
    worktrees: [
      {
        id: 'repo1::/home/me/app',
        repoId: 'repo1',
        displayName: 'app',
        path: '/home/me/app',
        branch: 'refs/heads/feat',
        hostId: 'local',
        identity: { key: 'server-key' }
      }
    ]
  },
  'repo.list': { repos: [{ id: 'repo1', displayName: 'App' }] },
  'folderWorkspace.list': {
    folderWorkspaces: [{ id: 'f1', name: 'Notes', folderPath: 'C:\\notes' }]
  }
}

function serverRows(hostId: string) {
  return [
    {
      id: `${hostId}|repo1::/home/me/app`,
      kind: 'worktree',
      name: 'app',
      project: 'App',
      projectId: null,
      path: '/home/me/app',
      branch: 'feat',
      hostId
    },
    {
      id: `${hostId}|folder:f1`,
      kind: 'folder',
      name: 'Notes',
      project: null,
      projectId: null,
      path: 'C:\\notes',
      branch: null,
      hostId
    }
  ]
}

afterEach(() => {
  vi.useRealTimers()
})

describe('listPluginWorkspaces', () => {
  it('answers exactly as before when no paired server is listed', async () => {
    const empty: PluginPairedRuntimeHosts = {
      list: async () => [],
      call: async () => {
        throw new Error('no server to call')
      }
    }
    const expected = { workspaces: LOCAL_ROWS, truncated: false }
    const withoutHosts = await listPluginWorkspaces(localCall, false)
    const withNoServers = await listPluginWorkspaces(localCall, false, localCall, {
      pairedRuntimes: empty
    })
    for (const result of [withoutHosts, withNoServers]) {
      // Strict: an old caller sees no new key, not even an empty skippedHosts.
      expect(JSON.parse(JSON.stringify(result))).toStrictEqual(expected)
    }
  })

  it('lists each answering server within its budget, and a slow, failing, malformed or offline one never costs the others', async () => {
    vi.useFakeTimers()
    const dialed: string[] = []
    const pairedRuntimes: PluginPairedRuntimeHosts = {
      list: async () => [
        { environmentId: 'env-a', offline: false },
        { environmentId: 'env-off', offline: true },
        { environmentId: 'env-slow', offline: false },
        { environmentId: 'env-err', offline: false },
        { environmentId: 'env-bad', offline: false },
        { environmentId: 'team box/2', offline: false }
      ],
      call: async (environmentId, method) => {
        dialed.push(environmentId)
        if (environmentId === 'env-slow') {
          // Ignores its abort signal: the budget must still end the wait.
          return new Promise(() => {})
        }
        if (environmentId === 'env-err') {
          throw new Error('selector_not_found')
        }
        if (environmentId === 'env-bad' && method === 'worktree.list') {
          return { worktrees: 'not a list' }
        }
        return SERVER_ANSWERS[method]
      }
    }

    const pending = listPluginWorkspaces(localCall, false, localCall, { pairedRuntimes })
    await vi.advanceTimersByTimeAsync(3000)
    const result = await pending

    expect(result).toEqual({
      workspaces: [
        ...LOCAL_ROWS,
        ...serverRows('runtime:env-a'),
        ...serverRows('runtime:team%20box%2F2')
      ],
      truncated: false,
      skippedHosts: [
        { hostId: 'runtime:env-off', reason: 'offline' },
        { hostId: 'runtime:env-slow', reason: 'timeout' },
        { hostId: 'runtime:env-err', reason: 'error' },
        { hostId: 'runtime:env-bad', reason: 'error' }
      ]
    })
    expect(new Set(result.workspaces.map((row) => row.id)).size).toBe(result.workspaces.length)
    expect(dialed).not.toContain('env-off')
  })

  it("keeps a server's workspace in its local twin's slot when the local rows fill the limit", async () => {
    const twin = {
      id: 'repo1::/home/me/app',
      repoId: 'repo1',
      displayName: 'app',
      path: '/home/me/app',
      hostId: 'runtime:env-a'
    }
    const others = Array.from({ length: 499 }, (_, i) => ({
      id: `repo1::/home/me/w${i}`,
      repoId: 'repo1',
      displayName: `w${i}`,
      path: `/home/me/w${i}`,
      hostId: 'local'
    }))
    const full: PluginRuntimeRpc = async (method) =>
      method === 'worktree.list'
        ? { worktrees: [twin, ...others], totalCount: 500 }
        : LOCAL_ANSWERS[method]
    const pairedRuntimes: PluginPairedRuntimeHosts = {
      list: async () => [{ environmentId: 'env-a', offline: false }],
      call: async (_environmentId, method) => SERVER_ANSWERS[method]
    }

    const result = await listPluginWorkspaces(full, false, full, { pairedRuntimes })

    expect(result.workspaces).toHaveLength(500)
    expect(result.workspaces[0]).toEqual(serverRows('runtime:env-a')[0])
    expect(result.workspaces.filter((row) => row.path === '/home/me/app')).toHaveLength(1)
    expect(result.truncated).toBe(true)
  })
})
