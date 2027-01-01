import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { workspaceChangedPayloadSchema } from '#shared/plugins/events/plugin-events'
import { PluginService } from './plugin-service'
import { installTestPlugin } from './plugin-service.test-fixture'
import type { PluginWorkerFactory } from './workers/worker-supervision/plugin-worker-startup'
import type {
  PluginWorkerHandle,
  PluginWorkerHostCallExecutor
} from './workers/parent-process/plugin-host-process-types'
import type { PluginRuntimeDelegate } from './workers/host-api/plugin-host-service-bindings'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

/** A service with one installed plugin whose worker subscribes to `workspace.changed`. */
async function serviceWithWorker() {
  const userDataPath = await mkdtemp(join(tmpdir(), 'orca-plugin-workspace-changes-'))
  roots.push(userDataPath)
  const plugin = await installTestPlugin(
    userDataPath,
    {
      id: 'demo',
      engines: { orca: '>=1.4.300' },
      main: 'worker.js',
      capabilities: [{ kind: 'workspace:read' }],
      contributes: { events: [{ on: 'workspace.changed' }] }
    },
    { 'worker.js': 'export default async function () {}' }
  )
  const heard: (string | undefined)[] = []
  let starts = 0
  let workerCall: PluginWorkerHostCallExecutor | null = null
  const workerFactory: PluginWorkerFactory = async (options) => {
    starts++
    workerCall = options.executeHostCall
    const handle: PluginWorkerHandle = {
      commands: [],
      invokeCommand: async () => undefined,
      deliverEvent: (_event, payload) => {
        heard.push(workspaceChangedPayloadSchema.parse(payload).context?.displayName)
      },
      requestFromPanel: async () => undefined,
      runHook: async () => undefined,
      notifyDataChanged: () => {},
      lastActivityAt: () => 0,
      inFlightCount: () => 0,
      dispose: async () => {},
      kill: () => {},
      onExit: () => {}
    }
    return handle
  }
  const service = new PluginService({
    userDataPath,
    hostVersion: '1.4.300',
    isPluginSystemEnabled: () => true,
    getDisabledPlugins: () => [],
    getPluginConsents: () => ({ [plugin.pluginKey]: plugin.consentFingerprint }),
    getDevPluginPaths: () => [],
    workerFactory
  })
  await service.initialize()
  let focused = 'wt-a'
  const delegate: PluginRuntimeDelegate = {
    resolveActiveWorktreeContext: async () => ({
      worktreeId: focused,
      path: `/${focused}`,
      branch: 'main',
      displayName: focused
    }),
    listTerminals: async () => ({ terminals: [] }),
    sendTerminal: async () => ({ accepted: false }),
    dispatchPluginNotification: async () => ({ delivered: false })
  }
  service.setRuntimeDelegate(delegate)
  const contextOf = (worktreeId: string) => ({
    context: { workspaceId: worktreeId, branch: 'main', displayName: worktreeId, terminals: [] }
  })
  return {
    service,
    pluginKey: plugin.pluginKey,
    heard,
    starts: () => starts,
    contextOf,
    focus: (worktreeId: string) => {
      focused = worktreeId
    },
    /** What the watcher sends after a check of workspace `worktreeId`. */
    emit: (worktreeId: string, previous?: string) =>
      service.emitEvent(
        'workspace.changed',
        contextOf(worktreeId),
        previous === undefined ? undefined : contextOf(previous)
      ),
    /** Waits until the worker has heard exactly `expected`, in order. */
    heardExactly: (expected: string[]) => vi.waitFor(() => expect(heard).toEqual(expected)),
    /** The worker reads the context itself, as a handler does when it subscribes. */
    workerReads: async () => {
      const outcome = await workerCall?.('workspace.readContext', undefined)
      expect(outcome?.ok).toBe(true)
    }
  }
}

// Each test ends with a context that must arrive. A worker hears contexts in the order they were
// sent, so when that one arrives alone after a skipped one, the skipped one was never sent.
it('sends a worker each workspace context once', async () => {
  const { service, emit, heardExactly } = await serviceWithWorker()
  emit('wt-a', 'wt-0')
  await heardExactly(['wt-a'])
  emit('wt-a', 'wt-a')
  emit('wt-b', 'wt-a')
  await heardExactly(['wt-a', 'wt-b'])
  await service.dispose()
})

it('sends a worker a switch back that its own read missed', async () => {
  const { service, focus, emit, heardExactly, workerReads } = await serviceWithWorker()
  emit('wt-a', 'wt-0')
  await heardExactly(['wt-a'])
  focus('wt-b')
  await workerReads()
  emit('wt-a', 'wt-a')
  await heardExactly(['wt-a', 'wt-a'])
  await service.dispose()
})

it("passes the watcher's previous read on, so a check that changed nothing wakes no worker", async () => {
  const { service, starts, contextOf, emit, heardExactly } = await serviceWithWorker()
  const publish = vi.spyOn(service.panelBridge, 'publishEvent')
  emit('wt-a', 'wt-a')
  emit('wt-b', 'wt-a')
  await heardExactly(['wt-b'])
  await service.dispose()

  expect(starts()).toBe(1)
  expect(publish).toHaveBeenCalledWith(
    'workspace.changed',
    contextOf('wt-a'),
    undefined,
    contextOf('wt-a')
  )
})

it('starts no worker on the first check, then starts it for the next visible change', async () => {
  const { service, starts, emit, heardExactly } = await serviceWithWorker()
  emit('wt-a')
  emit('wt-b', 'wt-a')
  await heardExactly(['wt-b'])
  await service.dispose()

  expect(starts()).toBe(1)
})

it('forgets what a stopped worker held, so a switch back to it starts the worker again', async () => {
  const { service, pluginKey, starts, emit, heardExactly } = await serviceWithWorker()
  emit('wt-a', 'wt-0')
  await heardExactly(['wt-a'])
  await service.deactivatePlugin(pluginKey)
  emit('wt-a', 'wt-b')
  await heardExactly(['wt-a', 'wt-a'])
  await service.dispose()

  expect(starts()).toBe(2)
})
