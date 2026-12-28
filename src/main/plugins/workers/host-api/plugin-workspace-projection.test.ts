import { expect, it, vi } from 'vitest'
import { workspaceChangedPayloadSchema } from '#shared/plugins/events/plugin-events'
import { PLUGIN_WORKSPACE_TERMINAL_LIMIT } from '#shared/plugins/workers/plugin-host-api-workspace-context'
import { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { resolveRemoteWorkspaceContext } from '../../../runtime/terminal/wait/active-worktree-context-fallback'
import { watchPluginWorkspaceContext } from '../../runtime/plugin-runtime-binding'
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

it('does not switch a plugin back to the old host when its terminal lookup finishes last', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const pending = Promise.withResolvers<void>()
  const changes: unknown[] = []
  let write: () => void
  let hostId: string
  const stop = watchPluginWorkspaceContext({
    delegate: {
      resolveActiveWorktreeContext: async () => ({
        worktreeId: 'repo::/checkout',
        path: '/checkout',
        displayName: 'Docs',
        branch: 'main',
        hostId
      }),
      listTerminals: async (_selector, _limit, options) => {
        if (options?.executionHostId === 'local') {
          await pending.promise
        }
        return { terminals: [] }
      },
      sendTerminal: async () => ({ accepted: false }),
      dispatchPluginNotification: async () => ({ delivered: false })
    },
    events: { wantsEvent: () => true, emitEvent: (_, payload) => changes.push(payload) },
    onSessionWritten: (listener) => {
      write = listener
      return () => {}
    },
    onStateWritten: () => () => {},
    delayMs: 0
  })
  const focus = async (host: string) => {
    hostId = host
    write()
    await vi.runOnlyPendingTimersAsync()
  }
  try {
    await focus('ssh:build')
    await focus('local')
    await focus('ssh:build')
    pending.resolve()
    await vi.runOnlyPendingTimersAsync()
    expect(changes).toMatchObject([{ context: { hostId: 'ssh:build' } }])
  } finally {
    stop()
    vi.useRealTimers()
  }
})
