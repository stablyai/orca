import { expect, it, vi } from 'vitest'
import { workspaceChangedPayloadSchema } from '#shared/plugins/events/plugin-events'
import { PLUGIN_WORKSPACE_TERMINAL_LIMIT } from '#shared/plugins/workers/plugin-host-api-workspace-context'
import { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { resolveRemoteWorkspaceContext } from '../../../runtime/terminal/wait/active-worktree-context-fallback'
import { PluginPanelBridge } from '../../panels/plugin-panel-bridge'
import { testPluginManifest } from '../../plugin-service.test-fixture'
import { watchPluginWorkspaceContext } from '../../runtime/plugin-runtime-binding'
import type { PluginRuntimeDelegate } from './plugin-host-service-bindings'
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

it('orders workspace snapshots by read start across panel replays and live changes', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const pending = Promise.withResolvers<void>()
  const lookups = new Map([['local', pending.promise]])
  const changes: unknown[] = []
  let write: () => void
  let hostId = 'local'
  const delegate: PluginRuntimeDelegate = {
    resolveActiveWorktreeContext: async () => ({
      worktreeId: 'repo::/checkout',
      path: '/checkout',
      displayName: 'Docs',
      branch: 'main',
      hostId
    }),
    listTerminals: async (_selector, _limit, options) => {
      const lookup = options?.executionHostId && lookups.get(options.executionHostId)
      if (lookup) {
        await lookup
      }
      return { terminals: [] }
    },
    sendTerminal: async () => ({ accepted: false }),
    dispatchPluginNotification: async () => ({ delivered: false })
  }
  const bridge = new PluginPanelBridge({
    runtimeDelegate: () => delegate,
    findApprovedPlugin: (pluginKey) => ({
      pluginKey,
      manifest: testPluginManifest({ id: 'demo' }),
      rootDir: '/demo',
      contentHash: null,
      consentFingerprint: 'approved',
      isDev: true
    }),
    grantedCapabilities: () => ['workspace:read'],
    runningWorker: () => null,
    ensureWorker: async () => {
      throw new Error('no worker')
    },
    log: () => () => {}
  })
  const panel = { id: 'one', surface: 'panel', contributionId: 'status' } as const
  bridge.subscribe('samples.demo', panel.id, 'workspace.changed')
  bridge.open(panel, 'samples.demo', (push) => changes.push(push))
  const stop = watchPluginWorkspaceContext({
    delegate,
    events: {
      wantsEvent: (event) => bridge.hasSubscribers(event),
      emitEvent: (event, payload, source) => bridge.publishEvent(event, payload, source)
    },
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
    const later: unknown[] = []
    bridge.open({ ...panel, id: 'two' }, 'samples.other', (push) => later.push(push))
    bridge.subscribe('samples.other', 'two', 'workspace.changed')
    bridge.publishEvent('workspace.changed', { context: null }, { pluginKey: 'samples.other' })
    pending.resolve()
    await vi.runOnlyPendingTimersAsync()
    const expected = [{ payload: { context: { hostId: 'ssh:build' } } }]
    expect(changes).toMatchObject(expected)
    expect.soft(later).toMatchObject([{ payload: { context: null } }, ...expected])

    const older = Promise.withResolvers<void>()
    const newer = Promise.withResolvers<void>()
    lookups.set('local', older.promise)
    lookups.set('ssh:build', newer.promise)
    await focus('local')
    hostId = 'ssh:build'
    const joining: unknown[] = []
    bridge.open({ ...panel, id: 'three' }, 'samples.demo', (push) => joining.push(push))
    bridge.subscribe('samples.demo', 'three', 'workspace.changed')
    older.resolve()
    await vi.runOnlyPendingTimersAsync()
    newer.resolve()
    await vi.runOnlyPendingTimersAsync()
    expect(changes).toMatchObject([...expected, { payload: { context: { hostId: 'local' } } }])
    expect(joining).toMatchObject(expected)
  } finally {
    stop()
    bridge.dispose()
    vi.useRealTimers()
  }
})
