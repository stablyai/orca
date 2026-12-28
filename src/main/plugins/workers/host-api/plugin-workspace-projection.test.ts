import { expect, it } from 'vitest'
import { workspaceChangedPayloadSchema } from '#shared/plugins/events/plugin-events'
import { resolveRemoteWorkspaceContext } from '../../../runtime/terminal/wait/active-worktree-context-fallback'
import {
  pluginFrameEventPayload,
  pluginWorkspaceTerminal,
  projectPluginWorkspaceContext
} from './plugin-workspace-projection'

// A paired checkout can share its raw id with another host. Frames must tell them apart without seeing the path.
it('keeps the paired host when removing a path-bearing workspace id from a frame event', async () => {
  const worktreeId = 'repo::/private/checkout'
  const context = await resolveRemoteWorkspaceContext(
    null,
    {
      workspaceContext: async () => ({
        worktreeId,
        path: '/private/checkout',
        branch: 'refs/heads/main',
        displayName: 'Docs'
      })
    },
    worktreeId,
    'runtime:build'
  )
  const listed = [
    { handle: 'local-twin', title: 'Local', executionHostId: 'local' },
    { handle: 'unknown', title: 'Unattributed' },
    { handle: 'remote', title: 'Build', executionHostId: 'runtime:build' }
  ] as const
  const event = workspaceChangedPayloadSchema.parse({
    context: projectPluginWorkspaceContext(context, listed.map(pluginWorkspaceTerminal))
  })
  expect(pluginFrameEventPayload('workspace.changed', event)).toEqual({
    context: {
      hostId: 'runtime:build',
      branch: 'main',
      displayName: 'Docs',
      terminals: [{ id: 'remote', title: 'Build' }]
    }
  })
})
