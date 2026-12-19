import { describe, expect, it } from 'vitest'
import { PLUGIN_EVENT_PAYLOAD_SCHEMAS } from '../../../shared/plugins/events/plugin-events'
import type {
  PluginPanelCaller,
  PluginPanelPush
} from '../../../shared/plugins/workers/plugin-panel-bridge-protocol'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import { testPluginManifest } from '../plugin-service.test-fixture'
import type { PluginRuntimeDelegate } from '../workers/host-api/plugin-host-service-bindings'
import { PluginPanelBridge } from './plugin-panel-bridge'

const plugin: ValidDiscoveredPlugin = {
  pluginKey: 'samples.demo',
  rootDir: '/tmp/samples-demo',
  isDev: false,
  manifest: testPluginManifest({ id: 'demo' }),
  consentFingerprint: 'consent-fingerprint',
  contentHash: 'content-hash'
}

const MAIN_WEB_CONTENTS = 5
const WINDOW_B_WEB_CONTENTS = 7

const delegate: PluginRuntimeDelegate = {
  resolveActiveWorktreeContext: async (windowKey) => ({
    worktreeId: windowKey === 'window-b' ? 'wt-b' : 'wt-a',
    path: '/repos/demo',
    branch: 'main',
    displayName: windowKey === 'window-b' ? 'B' : 'A'
  }),
  frameWindowOf: (webContentsId) => (webContentsId === WINDOW_B_WEB_CONTENTS ? 'window-b' : null),
  listTerminals: async () => ({ terminals: [] }),
  sendTerminal: async () => ({ accepted: false }),
  dispatchPluginNotification: async () => ({ delivered: false })
}

function bridgeWithPanels() {
  const bridge = new PluginPanelBridge({
    findApprovedPlugin: (pluginKey) => (pluginKey === plugin.pluginKey ? plugin : null),
    grantedCapabilities: () => ['workspace:read'],
    ensureWorker: async () => {
      throw new Error('no worker in this test')
    },
    runningWorker: () => null,
    log: () => () => {},
    runtimeDelegate: () => delegate
  })
  const heard: { main: PluginPanelPush[]; b: PluginPanelPush[] } = { main: [], b: [] }
  const open = (id: string, webContentsId: number, into: PluginPanelPush[]): void => {
    const caller: PluginPanelCaller = { id, surface: 'panel', contributionId: 'board' }
    bridge.open(caller, plugin.pluginKey, (push) => into.push(push), webContentsId)
    bridge.subscribe(plugin.pluginKey, id, 'workspace.changed')
  }
  open('panel-main', MAIN_WEB_CONTENTS, heard.main)
  open('panel-b', WINDOW_B_WEB_CONTENTS, heard.b)
  return { bridge, heard }
}

function names(pushes: readonly PluginPanelPush[]): (string | undefined)[] {
  return pushes.map((push) =>
    push.kind === 'event'
      ? PLUGIN_EVENT_PAYLOAD_SCHEMAS['workspace.changed'].parse(push.payload).context?.displayName
      : undefined
  )
}

describe('PluginPanelBridge per-window workspace events', () => {
  it("replays each new subscriber its own window's workspace", async () => {
    const { heard } = bridgeWithPanels()
    await expect.poll(() => names(heard.b)).toEqual(['B'])
    expect(names(heard.main)).toEqual(['A'])
  })

  it('delivers a window-scoped publish only to the panels that window draws', async () => {
    const { bridge, heard } = bridgeWithPanels()
    await expect.poll(() => heard.main.length + heard.b.length).toBe(2)
    expect([...bridge.listeningWindows('workspace.changed')]).toEqual(['window-b'])

    const change = (displayName: string) => ({
      context: { branch: 'main', displayName, terminals: [] }
    })
    expect(bridge.publishEvent('workspace.changed', change('Main again'), { window: null })).toBe(1)
    expect(
      bridge.publishEvent('workspace.changed', change('B again'), { window: 'window-b' })
    ).toBe(1)
    expect(names(heard.main)).toEqual(['A', 'Main again'])
    expect(names(heard.b)).toEqual(['B', 'B again'])
    // An unscoped publish (any other event, `orca plugin dev emit`) still reaches every panel.
    expect(bridge.publishEvent('workspace.changed', change('Everyone'))).toBe(2)
  })

  it('drops a replay that a newer workspace event overtook', async () => {
    const { bridge, heard } = bridgeWithPanels()
    // The replays' reads are still pending when the window's next change arrives.
    expect(
      bridge.publishEvent(
        'workspace.changed',
        { context: { branch: 'main', displayName: 'C', terminals: [] } },
        { window: 'window-b' }
      )
    ).toBe(1)
    await expect.poll(() => names(heard.main)).toEqual(['A'])
    expect(names(heard.b)).toEqual(['C'])
    // Only the replay that reached its panel counts, and only for the window it was drawn in.
    expect(bridge.replayCount('workspace.changed', null)).toBe(1)
    expect(bridge.replayCount('workspace.changed', 'window-b')).toBe(0)
  })
})
