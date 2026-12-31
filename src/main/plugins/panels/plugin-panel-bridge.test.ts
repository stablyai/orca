import { expect, it } from 'vitest'
import { pluginWorkerPanelPostSchema } from '#shared/plugins/workers/plugin-panel-bridge-protocol'
import {
  createPluginWorkerApiTables,
  createPluginWorkerOrcaApi
} from '#shared/plugins/workers/plugin-worker-orca-api'
import { parseStructuredJson, stringifyStructuredJson } from '#shared/runtime/structured-json-codec'
import { PluginPanelBridge } from './plugin-panel-bridge'

function openPanels() {
  const bridge = new PluginPanelBridge({
    findApprovedPlugin: () => null,
    grantedCapabilities: () => [],
    ensureWorker: () => Promise.reject(new Error('unexpected worker start')),
    runningWorker: () => null,
    log: () => () => {}
  })
  const received: [string, unknown][] = []
  for (const id of ['one', 'two']) {
    bridge.open({ id, surface: 'panel', contributionId: 'board' }, 'test.plugin', (push) => {
      if (push.kind === 'message') {
        received.push([id, push.payload])
      }
    })
  }
  const { panels } = createPluginWorkerOrcaApi({
    tables: createPluginWorkerApiTables(),
    grantedCapabilities: [],
    hostCall: () => Promise.resolve(null),
    log: () => {},
    postToPanels: (post) => bridge.onWorkerPost('test.plugin', post),
    postWithReceipt: async (post) => {
      const message = pluginWorkerPanelPostSchema.parse(
        parseStructuredJson(stringifyStructuredJson(post))
      )
      return bridge.onWorkerPost('test.plugin', message)
    }
  })
  return { panels, received, bridge }
}

it('does not broadcast a private post when a JavaScript worker mistypes the panel target', async () => {
  const { panels, received, bridge } = openPanels()
  for (const target of ['one', { panelId: 'one' }, {}, null]) {
    // @ts-expect-error JavaScript plugins can supply the wrong options shape.
    const receipt = await panels.postWithReceipt('board.changed', 'private', target)
    expect(receipt).toEqual({ status: 'refused', reason: 'invalid_params' })
  }
  expect(received).toEqual([])
  const targeted = await panels.postWithReceipt('board.changed', 'private', { panel: 'one' })
  const broadcast = await panels.postWithReceipt('board.changed', 'public')
  expect(targeted).toEqual({ status: 'accepted' })
  expect(broadcast).toEqual({ status: 'accepted' })
  expect(received).toEqual([
    ['one', 'private'],
    ['one', 'public'],
    ['two', 'public']
  ])
  bridge.dispose()
})

it('refuses a whole post before JSON IPC can silently drop a field', async () => {
  const { panels, received, bridge } = openPanels()
  const target = { panel: 'one' }
  for (const value of [() => 1, Symbol('revision')]) {
    expect(await panels.postWithReceipt('board.changed', { value }, target)).toEqual({
      status: 'refused',
      reason: 'unsupported'
    })
  }
  let revision = 0
  const payload = {
    get revision() {
      return ++revision
    }
  }
  expect(await panels.postWithReceipt('board.changed', payload, target)).toEqual({
    status: 'accepted'
  })
  expect(received).toEqual([['one', { revision: 1 }]])
  bridge.dispose()
})
