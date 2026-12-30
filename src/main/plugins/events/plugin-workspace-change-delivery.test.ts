import { expect, it } from 'vitest'
import type { PluginCapabilityKind } from '#shared/plugins/capabilities/plugin-capabilities'
import { workspaceChangedPayloadSchema } from '#shared/plugins/events/plugin-events'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import { testPluginManifest } from '../plugin-service.test-fixture'
import type { PluginWorkerHandle } from '../workers/parent-process/plugin-host-process-types'
import type { PluginRuntimeDelegate } from '../workers/host-api/plugin-host-service-bindings'
import type { PluginActiveTab } from '../workers/host-api/plugin-workspace-projection'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import { PluginPanelBridge } from '../panels/plugin-panel-bridge'
import { readPluginWorkspaceChange } from '../runtime/plugin-runtime-binding'
import { deliverPluginEvent } from './plugin-event-delivery'
import { emitPluginDevEvent } from '../development/plugin-dev-event-emit'
import { PluginWorkspaceChangeFilter } from './plugin-workspace-change-filter'

type Context = {
  workspaceId?: string
  branch: string
  displayName: string
  terminals: { id: string }[]
  activeTerminalId?: string
  activeSessionId?: string
}

const AGENT_READER = 'acme.agent-reader'
const WORKSPACE_READER = 'acme.workspace-reader'
const GRANTS: Record<string, PluginCapabilityKind[]> = {
  [AGENT_READER]: ['workspace:read', 'agent:read'],
  [WORKSPACE_READER]: ['workspace:read']
}

function context(fields: Partial<Context> = {}): Context {
  return {
    workspaceId: 'identity:repo-1',
    branch: 'main',
    displayName: 'repo',
    terminals: [{ id: 'term-1' }],
    ...fields
  }
}

/** An approved plugin whose worker subscribes to `workspace.changed`. */
function testPlugin(pluginKey: string): ValidDiscoveredPlugin {
  const [publisher = '', id = ''] = pluginKey.split('.')
  return {
    pluginKey,
    rootDir: `/plugins/${pluginKey}`,
    manifest: testPluginManifest({
      id,
      publisher,
      main: 'worker.js',
      capabilities: (GRANTS[pluginKey] ?? []).map((kind) => ({ kind })),
      contributes: { events: [{ on: 'workspace.changed' }] }
    }),
    consentFingerprint: 'test',
    contentHash: null,
    isDev: false
  }
}

/** A running worker that records each `workspace.changed` it is handed. */
function testWorker(onEvent: (payload: unknown) => void): PluginWorkerHandle {
  return {
    commands: [],
    invokeCommand: async () => undefined,
    deliverEvent: (_event, payload) => onEvent(payload),
    requestFromPanel: async () => undefined,
    runHook: async () => undefined,
    notifyDataChanged: () => {},
    lastActivityAt: () => 0,
    inFlightCount: () => 0,
    dispose: async () => {},
    kill: () => {},
    onExit: () => {}
  }
}

/** Two workers that subscribe to `workspace.changed`, one of them granted `agent:read`. */
function workers() {
  const filter = new PluginWorkspaceChangeFilter()
  const heard: { plugin: string; context: Context | null }[] = []
  let starts = 0
  const plugins = [AGENT_READER, WORKSPACE_READER].map(testPlugin)
  const emit = (next: Context, previous?: Context): Promise<void> => {
    deliverPluginEvent({
      event: 'workspace.changed',
      payload: { context: next },
      ...(previous ? { previous: { context: previous } } : {}),
      workspaceChanges: filter,
      plugins: () => plugins,
      ensureWorker: async (plugin) => {
        starts++
        return testWorker((payload) => {
          const { context } = workspaceChangedPayloadSchema.parse(payload)
          heard.push({ plugin: plugin.pluginKey, context })
        })
      },
      isRuntimeApproved: () => true,
      grantedCapabilities: (pluginKey) => GRANTS[pluginKey] ?? null,
      logWarning: () => () => {}
    })
    return new Promise((resolve) => setTimeout(resolve, 0))
  }
  return { filter, heard, emit, starts: () => starts }
}

// The watcher's read before a test starts; workers first hear a context that differs from it.
const before = context({ displayName: 'before' })

it('wakes no worker for a context it already holds', async () => {
  const { heard, emit, starts } = workers()
  await emit(context(), before)
  await emit(context(), context())

  expect(starts()).toBe(2)
  expect(heard.map(({ plugin }) => plugin)).toEqual([AGENT_READER, WORKSPACE_READER])
})

it('tells only agent readers when only the session in front changed', async () => {
  const { heard, emit } = workers()
  await emit(context({ activeSessionId: 'session-a' }), before)
  heard.length = 0
  await emit(context({ activeSessionId: 'session-b' }), context({ activeSessionId: 'session-a' }))

  expect(heard).toEqual([
    { plugin: AGENT_READER, context: context({ activeSessionId: 'session-b' }) }
  ])
})

it('tells a worker of a switch back that a handler started from a newer read missed', async () => {
  const { filter, heard, emit } = workers()
  await emit(context({ activeTerminalId: 'term-1' }), before)
  // A new handler of the workspace reader read the context while terminal 2 was in front.
  filter.read(WORKSPACE_READER, { context: context({ activeTerminalId: 'term-2' }) })
  heard.length = 0
  await emit(context({ activeTerminalId: 'term-1' }), context({ activeTerminalId: 'term-2' }))

  expect(heard).toEqual([
    { plugin: WORKSPACE_READER, context: context({ activeTerminalId: 'term-1' }) }
  ])
})

/** What a panel sees of the test workspace: frames never get a raw workspace id. */
function seen(fields: Partial<Context> = {}): Context {
  return {
    branch: 'main',
    displayName: 'repo',
    terminals: [{ id: 'term-a' }, { id: 'term-b' }],
    ...fields
  }
}

it('wakes no worker on the first check, when there is no previous read, even for a session change', async () => {
  const { heard, emit, starts } = workers()
  await emit(context({ activeSessionId: 'session-b' }))

  expect(starts()).toBe(0)
  expect(heard).toEqual([])
})

it('wakes no worker it never told anything for a change it cannot see', async () => {
  const { heard, emit, starts } = workers()
  await emit(context({ activeSessionId: 'session-b' }), context({ activeSessionId: 'session-a' }))

  expect(starts()).toBe(1)
  expect(heard).toEqual([
    { plugin: AGENT_READER, context: context({ activeSessionId: 'session-b' }) }
  ])
})

it('wakes a worker it never told anything for a change it can see', async () => {
  const { heard, emit } = workers()
  await emit(context({ activeTerminalId: 'term-1' }), context())

  expect(heard.map(({ plugin }) => plugin)).toEqual([AGENT_READER, WORKSPACE_READER])
})

it('compares the next real context with what a development emit sent a worker', async () => {
  const filter = new PluginWorkspaceChangeFilter()
  const heard: (string | undefined)[] = []
  const plugin = { ...testPlugin(WORKSPACE_READER), isDev: true }
  const eventDelivery = {
    plugins: () => [plugin],
    ensureWorker: async () =>
      testWorker((payload) => {
        heard.push(workspaceChangedPayloadSchema.parse(payload).context?.displayName)
      }),
    isRuntimeApproved: () => true,
    grantedCapabilities: (pluginKey: string) => GRANTS[pluginKey] ?? null,
    logWarning: () => () => {},
    workspaceChanges: filter
  }
  const realCheck = async (previous: Context): Promise<void> => {
    deliverPluginEvent({
      event: 'workspace.changed',
      payload: { context: context() },
      previous: { context: previous },
      ...eventDelivery
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  await realCheck(before)
  await emitPluginDevEvent({
    service: {
      options: { isPluginSystemEnabled: () => true, getDevPluginPaths: () => [plugin.rootDir] },
      getDiscovered: () => [plugin],
      eventDelivery,
      panelBridge: { publishEvent: () => 0 }
    },
    target: { pluginKey: WORKSPACE_READER },
    event: 'workspace.changed',
    payload: { context: context({ displayName: 'dev' }) }
  })
  await realCheck(context())

  expect(heard).toEqual(['repo', 'dev', 'repo'])
})

/** One worker of the workspace reader whose next start can be made to fail. */
function failingWorker() {
  const filter = new PluginWorkspaceChangeFilter()
  const heard: (string | undefined)[] = []
  const failures = { next: false }
  const plugin = { ...testPlugin(WORKSPACE_READER), isDev: true }
  const eventDelivery = {
    plugins: () => [plugin],
    ensureWorker: async () => {
      if (failures.next) {
        failures.next = false
        throw new Error('the entry file is missing')
      }
      return testWorker((payload) => {
        heard.push(workspaceChangedPayloadSchema.parse(payload).context?.displayName)
      })
    },
    isRuntimeApproved: () => true,
    grantedCapabilities: (pluginKey: string) => GRANTS[pluginKey] ?? null,
    logWarning: () => () => {},
    workspaceChanges: filter
  }
  const check = async (next: Context, previous: Context): Promise<void> => {
    deliverPluginEvent({
      event: 'workspace.changed',
      payload: { context: next },
      previous: { context: previous },
      ...eventDelivery
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  const devEmit = (next: Context): Promise<unknown> =>
    emitPluginDevEvent({
      service: {
        options: { isPluginSystemEnabled: () => true, getDevPluginPaths: () => [plugin.rootDir] },
        getDiscovered: () => [plugin],
        eventDelivery,
        panelBridge: { publishEvent: () => 0 }
      },
      target: { pluginKey: WORKSPACE_READER },
      event: 'workspace.changed',
      payload: { context: next }
    })
  return { heard, failures, check, devEmit }
}

it('tells a worker again of a context whose delivery failed', async () => {
  const { heard, failures, check } = failingWorker()
  await check(context(), before)
  failures.next = true
  await check(context({ displayName: 'b' }), context())
  // The watcher reads B again; the worker still holds the first context.
  await check(context({ displayName: 'b' }), context({ displayName: 'b' }))

  expect(heard).toEqual(['repo', 'b'])
})

it('leaves what a worker holds as it was when a development emit fails to start it', async () => {
  const { heard, failures, check, devEmit } = failingWorker()
  await check(context(), before)
  failures.next = true
  await expect(devEmit(context({ displayName: 'dev' }))).rejects.toThrow('did not start')
  await check(context({ displayName: 'dev' }), context())

  expect(heard).toEqual(['repo', 'dev'])
})

/** Panels of the two plugins over one workspace whose tab in front and session the test moves. */
function panels() {
  const state: {
    worktreeId: string
    displayName: string
    front: PluginActiveTab | null
    session?: string
  } = { worktreeId: 'wt-1', displayName: 'repo', front: null }
  // Reads the test holds back, in the order they started.
  const slowReads: (() => void)[] = []
  let slowReadsOwed = 0
  const delegate: PluginRuntimeDelegate = {
    resolveActiveWorktreeContext: () => {
      const answer = {
        worktreeId: state.worktreeId,
        path: '/repo',
        branch: 'main',
        displayName: state.displayName
      }
      if (slowReadsOwed === 0) {
        return Promise.resolve(answer)
      }
      slowReadsOwed--
      return new Promise((resolve) => {
        slowReads.push(() => resolve(answer))
      })
    },
    listTerminals: async () => ({
      terminals: ['a', 'b'].map((leaf) => ({
        handle: `term-${leaf}`,
        title: null,
        tabId: 'tab-1',
        leafId: `leaf-${leaf}`
      }))
    }),
    readActiveTab: () => state.front,
    listAgentStatuses: () =>
      state.session
        ? [
            {
              paneKey: chatPaneKey('chat'),
              worktreeId: state.worktreeId,
              state: 'working' as const,
              stateStartedAt: 1,
              providerSession: { id: state.session }
            }
          ]
        : [],
    sendTerminal: async () => ({ accepted: false }),
    dispatchPluginNotification: async () => ({ delivered: false })
  }
  const bridge = new PluginPanelBridge({
    findApprovedPlugin: testPlugin,
    grantedCapabilities: (pluginKey) => GRANTS[pluginKey] ?? null,
    ensureWorker: async () => {
      throw new Error('panels here make no requests')
    },
    runningWorker: () => null,
    log: () => () => {},
    runtimeDelegate: () => delegate
  })
  const heard: { panel: string; context: Context | null }[] = []
  const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))
  return {
    bridge,
    heard,
    state,
    open: async (panel: string, pluginKey: string) => {
      bridge.open({ id: panel, surface: 'panel', contributionId: 'main' }, pluginKey, (push) => {
        if (push.kind === 'event' && push.event === 'workspace.changed') {
          heard.push({ panel, context: workspaceChangedPayloadSchema.parse(push.payload).context })
        }
      })
      bridge.subscribe(pluginKey, panel, 'workspace.changed')
      await settle()
    },
    slowNextRead: () => {
      slowReadsOwed++
    },
    finishSlowRead: async (index = 0) => {
      slowReads[index]?.()
      await settle()
    },
    /** What the watcher does after a check: read the context as it is now and publish it. */
    publish: async () => {
      bridge.publishEvent('workspace.changed', (await readPluginWorkspaceChange(delegate)).change)
    },
    settle
  }
}

const terminalInFront = (leaf: string): PluginActiveTab => ({
  type: 'terminal',
  paneKey: `tab-1:leaf-${leaf}`
})
const chatInFront: PluginActiveTab = { type: 'agent-session', sessionId: 'chat' }

it('sends a panel each change once, though the watcher publishes after every check', async () => {
  const { heard, state, open, publish } = panels()
  await open('panel-1', WORKSPACE_READER)
  await publish()
  state.front = terminalInFront('a')
  await publish()
  await publish()

  expect(heard).toEqual([
    // The replay as the panel subscribed; the same context right after is not sent again.
    { panel: 'panel-1', context: seen() },
    { panel: 'panel-1', context: seen({ activeTerminalId: 'term-a' }) }
  ])
})

it('starts a panel from its replay, so a session-only change never reaches one without agent:read', async () => {
  const { heard, state, open, publish } = panels()
  state.front = chatInFront
  state.session = 'session-a'
  await open('agents', AGENT_READER)
  await open('workspace', WORKSPACE_READER)
  heard.length = 0
  state.session = 'session-b'
  await publish()

  expect(heard).toEqual([{ panel: 'agents', context: seen({ activeSessionId: 'session-b' }) }])
})

it('sends a switch back to a panel that subscribed during it', async () => {
  const { heard, state, open, publish } = panels()
  state.front = terminalInFront('a')
  await open('old', WORKSPACE_READER)
  // Terminal B comes to the front, and a new panel replays it before the watcher's next read.
  state.front = terminalInFront('b')
  await open('new', WORKSPACE_READER)
  heard.length = 0
  state.front = terminalInFront('a')
  await publish()

  expect(heard).toEqual([{ panel: 'new', context: seen({ activeTerminalId: 'term-a' }) }])
})

it('tells a panel of a move between workspaces that look the same', async () => {
  const { heard, state, open, publish } = panels()
  await open('panel-1', WORKSPACE_READER)
  heard.length = 0
  // Raw workspace ids embed a path, so panels never see them.
  state.worktreeId = 'wt-2'
  await publish()

  expect(heard).toEqual([{ panel: 'panel-1', context: seen() }])
})

it('drops a replay that a newer event overtook', async () => {
  const { heard, state, open, slowNextRead, finishSlowRead, publish } = panels()
  slowNextRead()
  await open('panel-1', WORKSPACE_READER)
  state.front = terminalInFront('b')
  await publish()
  await finishSlowRead()

  expect(heard).toEqual([{ panel: 'panel-1', context: seen({ activeTerminalId: 'term-b' }) }])
})

it('answers a new handler with an overtaking event even when the panel already holds it', async () => {
  const { bridge, heard, open, slowNextRead, finishSlowRead, publish, settle } = panels()
  await open('panel-1', WORKSPACE_READER)
  heard.length = 0
  // A second handler subscribes; its replay is slow, and the next event is unchanged.
  slowNextRead()
  bridge.subscribe(WORKSPACE_READER, 'panel-1', 'workspace.changed')
  await settle()
  await publish()
  await finishSlowRead()

  expect(heard).toEqual([{ panel: 'panel-1', context: seen() }])
})

it('always delivers a development emit, and later events compare with it', async () => {
  const { bridge, heard, open, publish } = panels()
  await open('panel-1', WORKSPACE_READER)
  heard.length = 0
  // Exactly the context the panel holds from its replay.
  const held = { context: { ...seen(), workspaceId: 'wt-1' } }

  expect(bridge.publishEvent('workspace.changed', held, { pluginKey: WORKSPACE_READER })).toBe(1)
  await publish()

  expect(heard).toEqual([{ panel: 'panel-1', context: seen() }])
})

// A read takes the workspace name when it starts, so each replay below carries the name of its
// own moment.
for (const order of [
  ['newer', 'older'],
  ['older', 'newer']
] as const) {
  it(`delivers only the newer of two overlapping replays when the ${order[0]} finishes first`, async () => {
    const { bridge, heard, state, open, slowNextRead, finishSlowRead, settle } = panels()
    state.displayName = 'older'
    slowNextRead()
    await open('panel-1', WORKSPACE_READER)
    state.displayName = 'newer'
    slowNextRead()
    bridge.subscribe(WORKSPACE_READER, 'panel-1', 'workspace.changed')
    await settle()
    for (const which of order) {
      await finishSlowRead(which === 'older' ? 0 : 1)
    }

    expect(heard).toEqual([{ panel: 'panel-1', context: seen({ displayName: 'newer' }) }])
  })
}
