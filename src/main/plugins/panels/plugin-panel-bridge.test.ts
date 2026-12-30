import { expect, it } from 'vitest'
import {
  createPluginWorkerApiTables,
  createPluginWorkerOrcaApi
} from '#shared/plugins/workers/plugin-worker-orca-api'
import { PluginPanelBridge } from './plugin-panel-bridge'

it('does not broadcast a private post when a JavaScript worker mistypes the panel target', async () => {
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
    postWithReceipt: (post) => Promise.resolve(bridge.onWorkerPost('test.plugin', post))
  })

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
