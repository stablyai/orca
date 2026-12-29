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
  const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20))
  return {
    service,
    heard,
    starts: () => starts,
    settle,
    focus: (worktreeId: string) => {
      focused = worktreeId
    },
    /** What the watcher sends after a check of workspace `worktreeId`. */
    emit: async (worktreeId: string) => {
      service.emitEvent('workspace.changed', {
        context: {
          workspaceId: worktreeId,
          branch: 'main',
          displayName: worktreeId,
          terminals: []
        }
      })
      await settle()
    },
    /** The worker reads the context itself, as a handler does when it subscribes. */
    workerReads: async () => {
      const outcome = await workerCall?.('workspace.readContext', undefined)
      expect(outcome?.ok).toBe(true)
    }
  }
}

it('sends a worker each workspace context once', async () => {
  const { service, heard, emit } = await serviceWithWorker()
  await emit('wt-a')
  await emit('wt-a')
  await service.dispose()

  expect(heard).toEqual(['wt-a'])
})

it('sends a worker a switch back that its own read missed', async () => {
  const { service, heard, focus, emit, workerReads } = await serviceWithWorker()
  await emit('wt-a')
  focus('wt-b')
  await workerReads()
  await emit('wt-a')
  await service.dispose()

  expect(heard).toEqual(['wt-a', 'wt-a'])
})

it("passes the watcher's previous read on, so a check that changed nothing wakes no worker", async () => {
  const { service, starts, settle } = await serviceWithWorker()
  const publish = vi.spyOn(service.panelBridge, 'publishEvent')
  const unchanged = {
    context: { workspaceId: 'wt-a', branch: 'main', displayName: 'wt-a', terminals: [] }
  }
  service.emitEvent('workspace.changed', unchanged, unchanged)
  await settle()
  await service.dispose()

  expect(starts()).toBe(0)
  expect(publish).toHaveBeenCalledWith('workspace.changed', unchanged, undefined, unchanged)
})
