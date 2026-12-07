import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeClient } from '../runtime/client'
import { readEnclosingWorkspaceCatalog } from './enclosing-workspace-catalog'
import { resolveCurrentWorktreeSelection } from './workspace-selector'

function makeMockClient(handler: (method: string, params?: unknown) => Promise<unknown>) {
  const call = vi.fn(async (method: string, params?: unknown) => ({
    id: 'rpc-1',
    ok: true as const,
    result: await handler(method, params),
    _meta: { runtimeId: 'rt-1' }
  }))
  return {
    isRemote: false,
    userDataPath: '/tmp/orca-test-profile',
    call
  } as unknown as RuntimeClient & { call: ReturnType<typeof vi.fn> }
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('CLI workspace-selection optimizations', () => {
  it('fetches catalog tables in one parallel wave and caches repeat lookups per client+cwd', async () => {
    const client = makeMockClient(async (method) => {
      if (method === 'worktree.list') {
        return { worktrees: [{ id: 'repo-1::/tmp/repo', path: '/tmp/repo' }] }
      }
      if (method === 'folderWorkspace.list') {
        return { folderWorkspaces: [] }
      }
      if (method === 'projectGroup.list') {
        return { groups: [] }
      }
      if (method === 'repo.list') {
        return { repos: [] }
      }
      throw new Error(`unexpected method: ${method}`)
    })

    const [first, second] = await Promise.all([
      readEnclosingWorkspaceCatalog(client, '/tmp/repo'),
      readEnclosingWorkspaceCatalog(client, '/tmp/repo')
    ])
    expect(first).toBe(second)
    expect(client.call).toHaveBeenCalledTimes(4)
  })

  it('disambiguates equal-depth workspaces sharing cwd using ORCA_AGENT_SESSION_ID', async () => {
    vi.stubEnv('ORCA_AGENT_SESSION_ID', '6f1c2d3e-4a5b-4c6d-8e7f-9a0b1c2d3e4f')
    vi.stubEnv('ORCA_WORKTREE_ID', '')
    vi.stubEnv('ORCA_WORKSPACE_ID', '')

    const client = makeMockClient(async (method) => {
      if (method === 'worktree.list') {
        return {
          worktrees: [
            { id: 'repo-1::/home/jpster', path: '/home/jpster' },
            { id: 'repo-2::/home/jpster', path: '/home/jpster' }
          ]
        }
      }
      if (method === 'folderWorkspace.list') {
        return { folderWorkspaces: [] }
      }
      if (method === 'projectGroup.list') {
        return { groups: [] }
      }
      if (method === 'repo.list') {
        return { repos: [] }
      }
      if (method === 'orchestration.partyLocation') {
        return {
          location: {
            kind: 'chat',
            worktreeId: 'repo-2::/home/jpster'
          }
        }
      }
      throw new Error(`unexpected method: ${method}`)
    })

    const selected = await resolveCurrentWorktreeSelection('/home/jpster', client, 'worktree')
    expect(selected.worktreeId).toBe('repo-2::/home/jpster')
    expect(selected.selector).toBe('id:repo-2::/home/jpster')
  })
})
