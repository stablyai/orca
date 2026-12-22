import { describe, expect, it, vi } from 'vitest'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import type { PluginWorkerHandle } from '../workers/parent-process/plugin-host-process-types'
import { PluginPanelBridge } from './plugin-panel-bridge'

describe('PluginPanelBridge.request', () => {
  it('never reaches the worker for a panel session that closed while the worker was starting', async () => {
    let started: (worker: PluginWorkerHandle) => void = () => undefined
    const requestFromPanel = vi.fn(async () => 'moved')
    const bridge = new PluginPanelBridge({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: request reads only manifest.main before it asks for the worker.
      findApprovedPlugin: () => ({ manifest: { main: 'worker.mjs' } }) as ValidDiscoveredPlugin,
      grantedCapabilities: () => [],
      ensureWorker: () => new Promise((resolve) => (started = resolve)),
      runningWorker: () => null,
      log: () => () => undefined
    })

    const answer = bridge.request({
      pluginKey: 'acme.board',
      caller: { id: 'panel-1', surface: 'panel', contributionId: 'board' },
      name: 'move',
      input: { id: 3 }
    })
    bridge.close('panel-1')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: request calls only requestFromPanel on the worker.
    started({ requestFromPanel } as unknown as PluginWorkerHandle)

    await expect(answer).rejects.toMatchObject({ code: 'cancelled' })
    expect(requestFromPanel).not.toHaveBeenCalled()
  })
})
