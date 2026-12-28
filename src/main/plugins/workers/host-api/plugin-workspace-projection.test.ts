import { expect, it } from 'vitest'
import { workspaceChangedPayloadSchema } from '#shared/plugins/events/plugin-events'
import { PLUGIN_WORKSPACE_TERMINAL_LIMIT } from '#shared/plugins/workers/plugin-host-api-workspace-context'
import { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { resolveRemoteWorkspaceContext } from '../../../runtime/terminal/wait/active-worktree-context-fallback'
import {
  listPluginWorkspaceTerminals,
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

it('keeps handles on the focused host when another host fills the first page', async () => {
  const { registry, queries } = new OrcaRuntimeService(null).parts
  const worktreeId = 'repo::/private/checkout'
  for (let i = 0; i < PLUGIN_WORKSPACE_TERMINAL_LIMIT; i++) {
    registry.registerPty(`remote:other@@pty-${i}`, worktreeId)
  }
  registry.registerPty('remote:unattributed', worktreeId)
  registry.registerPty('remote:wsl%3Abuild@@shell', worktreeId)
  const listed = await listPluginWorkspaceTerminals(queries, worktreeId, 'runtime:wsl:build')
  expect(listed.map((row) => row.executionHostId)).toEqual(['runtime:wsl%3Abuild'])
})
