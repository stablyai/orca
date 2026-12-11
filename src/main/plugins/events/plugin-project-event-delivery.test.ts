import { expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { parsePluginManifest } from '../../../shared/plugins/manifest/plugin-manifest'
import { projectEventPayloadSchema } from '../../../shared/plugins/events/plugin-events'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import type { PluginWorkerHandle } from '../workers/parent-process/plugin-host-process-types'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../../persistence/persistence-test-harness'
import {
  readPluginProjectCatalog,
  watchPluginProjectCatalog
} from './plugin-project-catalog-events'
import {
  deliverPluginEvent,
  pluginWorkersWantEvent,
  type PluginEventDeliveryContext
} from './plugin-event-delivery'

it('keeps worker project catalogs ordered through delayed and rejected acquisition', async () => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-project-delivery-order-'))
  const parsed = parsePluginManifest({
    manifestVersion: 2,
    execution: 'trusted-worker',
    id: 'projects',
    publisher: 'samples',
    name: 'Projects',
    version: '1.0.0',
    main: 'main.mjs',
    engines: { orca: '>=1.4.306' },
    capabilities: [{ kind: 'workspace:read' }],
    contributes: {
      events: [{ on: 'project.added' }, { on: 'project.changed' }, { on: 'project.removed' }]
    }
  })
  if (!parsed.ok) {
    throw new Error(parsed.error)
  }
  const slow: ValidDiscoveredPlugin = {
    pluginKey: 'samples.slow',
    rootDir: testState.dir,
    manifest: parsed.manifest,
    consentFingerprint: 'fixture',
    contentHash: null,
    isDev: true
  }
  const fast = { ...slow, pluginKey: 'samples.fast' }
  const rows = new Map<string, Map<string, string>>()
  const received = new Map<string, string[]>()
  const handles = new Map<string, PluginWorkerHandle>()
  for (const plugin of [slow, fast]) {
    const projects = new Map<string, string>()
    const events: string[] = []
    rows.set(plugin.pluginKey, projects)
    received.set(plugin.pluginKey, events)
    handles.set(plugin.pluginKey, {
      commands: [],
      invokeCommand: async () => undefined,
      deliverEvent(event, payload) {
        const { project } = projectEventPayloadSchema.parse(payload)
        events.push(event)
        if (event === 'project.removed') {
          projects.delete(project.id)
        } else {
          projects.set(project.id, project.name)
        }
      },
      requestFromPanel: async () => undefined,
      runHook: async () => undefined,
      notifyDataChanged: () => undefined,
      lastActivityAt: () => 0,
      inFlightCount: () => 0,
      dispose: async () => undefined,
      kill: () => undefined,
      onExit: () => undefined
    })
  }
  const delayed = Promise.withResolvers<PluginWorkerHandle>()
  let firstSlow = true
  let rejectSlow = false
  const warnings: string[] = []
  const delivery: PluginEventDeliveryContext = {
    plugins: () => [slow, fast],
    ensureWorker: async (plugin) => {
      if (plugin === slow && firstSlow) {
        firstSlow = false
        return delayed.promise
      }
      if (plugin === slow && rejectSlow) {
        rejectSlow = false
        throw new Error('fixture acquisition failed')
      }
      return handles.get(plugin.pluginKey)!
    },
    isRuntimeApproved: () => true,
    grantedCapabilities: () => ['workspace:read'],
    logWarning: () => (line) => warnings.push(line)
  }
  const store = createStore()
  const stop = watchPluginProjectCatalog({
    read: () => readPluginProjectCatalog(store),
    events: {
      wantsEvent: (event) =>
        pluginWorkersWantEvent(event, delivery.plugins(), delivery.isRuntimeApproved),
      emitEvent: (event, payload) => deliverPluginEvent({ event, payload, ...delivery })
    },
    onStateWritten: (listener) => store.onStateWritten(listener),
    onListenersChanged: () => () => {}
  })
  try {
    const removed = makeRepo({ id: 'removed', path: join(testState.dir, 'removed') })
    store.addRepo(removed)
    store.removeProjectForHost(removed)
    await setImmediate()
    expect(received.get(fast.pluginKey)).toEqual(['project.added', 'project.removed'])
    expect(received.get(slow.pluginKey)).toEqual([])
    delayed.resolve(handles.get(slow.pluginKey)!)
    await setImmediate()
    expect(received.get(slow.pluginKey)).toEqual(['project.added', 'project.removed'])
    expect([...rows.get(slow.pluginKey)!]).toEqual([])
    expect([...rows.get(fast.pluginKey)!]).toEqual([])

    rejectSlow = true
    const retained = makeRepo({ id: 'retained', path: join(testState.dir, 'retained') })
    store.addRepo(retained)
    store.updateRepo(retained, { displayName: 'After failed acquisition' })
    await setImmediate()
    expect(warnings).toEqual(['event project.added dropped: fixture acquisition failed'])
    expect(received.get(slow.pluginKey)).toEqual([
      'project.added',
      'project.removed',
      'project.changed'
    ])
    expect([...rows.get(slow.pluginKey)!]).toEqual([['retained', 'After failed acquisition']])
  } finally {
    delayed.resolve(handles.get(slow.pluginKey)!)
    stop()
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  }
})
