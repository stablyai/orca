import { afterEach, expect, it } from 'vitest'
import type { PluginHostListEntry, PluginHostPanel } from '#shared/plugins/plugin-list-entry'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { RpcDispatcher } from '../../dispatcher'
import { noClientBrowserPages } from '../../testing/no-client-browser-pages.test-fixtures'
import { PLUGIN_LIST_METHODS } from './plugin-list-rpc'
import { setIdlePluginListForRpc } from './plugin-rpc-slots'

afterEach(() => setIdlePluginListForRpc(null))

function plugin(
  key: string,
  panels: PluginHostPanel[],
  execution: PluginHostListEntry['execution'] = 'trusted-worker'
): PluginHostListEntry {
  return {
    pluginKey: `acme.${key}`,
    consentFingerprint: 'fp',
    name: key,
    version: '1.0.0',
    publisher: 'acme',
    description: 'Reads the team board',
    repository: `https://github.com/acme/${key}`,
    status: 'running',
    needsReconsent: false,
    isDev: true,
    official: false,
    bundled: false,
    capabilities: [{ kind: 'network', description: 'Reach api.acme.test' }],
    panels,
    commands: [],
    hasWorker: execution === 'trusted-worker',
    execution,
    restarts: 0,
    source: {
      kind: 'local-path',
      reference: `/Users/dev/plugins/${key}`,
      resolvedCommit: null,
      contentHash: 'hash'
    }
  }
}

it('lists to a phone only the panels it may open, and nothing else about the plugins', async () => {
  const entries = [
    plugin('board', [
      { id: 'board', title: 'Board', tabKey: 'plugin:acme.board:board', mobile: true },
      { id: 'admin', title: 'Admin', tabKey: 'plugin:acme.board:admin' }
    ]),
    plugin('desk', [{ id: 'desk', title: 'Desk', tabKey: 'plugin:acme.desk:desk' }]),
    // No worker: its frame could resolve DNS names on the phone, so it stays on the desktop.
    plugin(
      'sheet',
      [{ id: 'sheet', title: 'Sheet', tabKey: 'plugin:acme.sheet:sheet', mobile: true }],
      'sandboxed-ui'
    )
  ]
  setIdlePluginListForRpc(async () => entries)
  const dispatcher = new RpcDispatcher({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the dispatcher reads only the runtime id and its browser routing (no client pages); plugins.list reads the idle list set above.
    runtime: {
      parts: { host: { getRuntimeId: () => 'runtime-test' }, browser: noClientBrowserPages }
    } as unknown as OrcaRuntimeService,
    methods: PLUGIN_LIST_METHODS
  })
  const list = (options: Parameters<RpcDispatcher['dispatch']>[1]) =>
    dispatcher.dispatch(
      { id: '1', authToken: 'test', method: 'plugins.list', params: null },
      options
    )

  await expect(
    list({ callerScope: { kind: 'mobile' }, pairedDeviceId: 'phone-1', clientKind: 'mobile' })
  ).resolves.toMatchObject({
    ok: true,
    result: [
      {
        pluginKey: 'acme.board',
        name: 'board',
        status: 'running',
        panels: [{ id: 'board', title: 'Board', mobile: true }]
      }
    ]
  })
  const phone = await list({ callerScope: { kind: 'mobile' }, pairedDeviceId: 'phone-1' })
  expect(JSON.stringify(phone)).not.toMatch(
    /github\.com|api\.acme|\/Users\/|Admin|Desk|Sheet|Reads the team/
  )
  await expect(list({})).resolves.toMatchObject({ ok: true, result: entries })
})
