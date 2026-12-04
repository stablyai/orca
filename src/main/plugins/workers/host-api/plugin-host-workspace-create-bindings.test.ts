import { expect, it } from 'vitest'
import { createPluginServiceHostCall } from '../../runtime/plugin-service-host-call'
import { bindPluginHostServices } from './plugin-host-service-bindings'

it('creates a workspace under a parent of its own project only', async () => {
  const creates: unknown[] = []
  const services = bindPluginHostServices({
    pluginsDataDir: '',
    delegate: {
      callRuntime: async (method, params) => {
        if (method === 'repo.list') {
          return { repos: [{ id: 'repo-a' }, { id: 'repo-b' }] }
        }
        if (method === 'worktree.list') {
          return {
            worktrees: [
              { id: 'repo-a::/a', repoId: 'repo-a', path: '/a', identity: { key: 'a-main' } },
              { id: 'repo-b::/b', repoId: 'repo-b', path: '/b' }
            ]
          }
        }
        if (method === 'worktree.create') {
          creates.push(params)
          return { worktree: { id: 'repo-a::/a-child' } }
        }
        throw new Error(`unexpected ${method}`)
      },
      resolveActiveWorktreeContext: async () => null,
      listTerminals: async () => ({ terminals: [] }),
      sendTerminal: async () => ({ accepted: false }),
      dispatchPluginNotification: async () => ({ delivered: false })
    }
  })
  const hostCall = createPluginServiceHostCall(() => ({
    grantedCapabilities: ['workspace:create'],
    services,
    audit: { record: async () => undefined },
    scope: { assertActive: () => {} }
  }))
  const create = (parentWorkspaceId: string) =>
    hostCall(
      'test.creator',
      'workspace.create',
      { projectId: 'repo-a', name: 'child', parentWorkspaceId },
      'worker'
    )

  await expect(create('repo-b::/b')).resolves.toMatchObject({ ok: false, code: 'action_failed' })
  expect(creates).toEqual([])

  await expect(create('identity:a-main')).resolves.toMatchObject({ ok: true })
  expect(creates).toMatchObject([{ parentWorktree: 'identity:a-main' }])
})
