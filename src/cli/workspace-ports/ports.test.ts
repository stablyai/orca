import { afterEach, describe, expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { PORTS_HANDLERS } from './ports'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('orca ports for git-anchored Task Folder workspaces', () => {
  it.each([
    ['updated host (owner.path is taskFolderRoot)', '/tasks/fix-login'],
    ['older host (owner.path is git.path)', '/tasks/fix-login/web']
  ])(
    'returns the workspace port for %s and excludes other workspaces',
    async (_label, ownerPath) => {
      const id = 'web::/tasks/fix-login/web'
      const client = new RuntimeClient('/tmp/orca-ports-test')
      vi.spyOn(client, 'call').mockImplementation(async (method) => {
        if (method === 'worktree.show') {
          return {
            id: '1',
            ok: true,
            _meta: { runtimeId: 'host' },
            result: {
              worktree: {
                id,
                taskFolderRoot: '/tasks/fix-login',
                git: { path: '/tasks/fix-login/web' }
              }
            }
          }
        }
        if (method === 'workspacePorts.scanHost') {
          return {
            id: '2',
            ok: true,
            _meta: { runtimeId: 'host' },
            result: {
              executionHostId: 'local',
              platform: 'darwin',
              scannedAt: 1,
              ports: [
                {
                  id: '127.0.0.1:5173:41',
                  bindHost: '127.0.0.1',
                  connectHost: '127.0.0.1',
                  port: 5173,
                  pid: 41,
                  processName: 'node',
                  protocol: 'http',
                  kind: 'workspace',
                  owner: {
                    worktreeId: id,
                    repoId: 'web',
                    displayName: 'fix-login',
                    path: ownerPath,
                    confidence: 'cwd'
                  }
                },
                {
                  id: '127.0.0.1:3000:99',
                  bindHost: '127.0.0.1',
                  connectHost: '127.0.0.1',
                  port: 3000,
                  pid: 99,
                  processName: 'node',
                  protocol: 'http',
                  kind: 'workspace',
                  owner: {
                    worktreeId: 'other::/tasks/other',
                    repoId: 'other',
                    displayName: 'other',
                    path: '/tasks/other',
                    confidence: 'cwd'
                  }
                }
              ]
            }
          }
        }
        throw new Error(`unexpected ${method}`)
      })
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})

      await PORTS_HANDLERS.ports({
        flags: new Map<string, string | boolean>([['worktree', `id:${id}`]]),
        client,
        cwd: '/tasks/fix-login',
        json: true,
        rawArgs: []
      })

      const output = JSON.parse(String(log.mock.lastCall?.[0]))
      expect(output.result.ports).toHaveLength(1)
      expect(output.result.ports[0]).toMatchObject({
        port: 5173,
        owner: { worktreeId: id, path: ownerPath }
      })
    }
  )
})
