// A paired Mac streaming a WSL host's browser page that its Windows desktop renders, through the
// real relay, host runtime, browser-host lease and page executor; only the Electron guest is fake.
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import { pairedRuntimeConnectionFromOffer } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { sendRemoteRuntimeRequestOnOwnSocket } from '../../../shared/remote-runtime/requests/remote-runtime-request-own-socket'
import { rig, settleTeammateRig } from '../../bots/team-share/teammate-tabs.test-support'
import { servePagesHeadless } from '../../bots/team-share/teammate-browser-pages.test-support'
import { withTeamSharingOn } from '../../bots/team-share/team-sharing-switch.test-fixture'
import { PairedRuntimeBrowserClientHost } from '../../browser/client-hosts/lifecycle/paired-runtime-browser-client-host'
import { PairedRuntimeBrowserClientHostComposition } from '../../browser/client-hosts/lifecycle/paired-runtime-browser-client-host-composition'
import { PairedRuntimeBrowserClientHostRegistry } from '../../browser/client-hosts/lifecycle/paired-runtime-browser-client-host-registry'
import { createHarness } from '../../browser/client-pages/execution/browser-client-page-command-executor-test-harness'
import { wakeBrowserClientPage } from '../../browser/client-pages/lifecycle/browser-client-page-memory-registry'
import { setRuntimeBrowserCommandsFactory } from '../browser/installation/runtime-browser-commands-factory'
import { BROWSER_CLIENT_HOST_METHODS } from '../rpc/methods/browser/browser-client-host'
import { BROWSER_CORE_METHODS } from '../rpc/methods/browser/browser-core'
import { BROWSER_SCREENCAST_METHODS } from '../rpc/methods/browser/browser-screencast'
import { SESSION_TAB_METHODS } from '../rpc/methods/session-tabs/session-tabs'
import type { MobileDesktopRelayHosts } from './mobile-desktop-relay-hosts'
import { startRelayTopology } from './relayed-lanes-topology.test-fixture'

vi.mock('../rpc/server/pairing/wsl-orcad-runtime-children', () => ({
  hostsRuntimeChildren: () => true
}))
withTeamSharingOn()

const WINDOWS = 'windows'
const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
  setRuntimeBrowserCommandsFactory(null)
  await settleTeammateRig()
})

/** The Windows app's side of the lease; `restart` is a new app that has hosted nothing yet. */
function windowsBrowserHost(hosts: MobileDesktopRelayHosts, authorityRuntimeId: string) {
  const guests: ReturnType<typeof createHarness>['renderer'][] = []
  const newRegistry = (connection: ReturnType<typeof pairedRuntimeConnectionFromOffer>) =>
    new PairedRuntimeBrowserClientHostRegistry({
      createComposition: (input, { onActivitySettled }) => {
        const page = createHarness()
        guests.push(page.renderer)
        page.dependencies.retainNetworkRoute.mockImplementation(async (key) => ({
          ...page.route,
          key
        }))
        Object.assign(page.dependencies.routeWebContents, {
          initializeGuest: async (_claim: unknown, url: string) => url
        })
        return new PairedRuntimeBrowserClientHostComposition({
          initialInput: {
            ...input,
            authorityConnectionIdentity: 'authority',
            pairingAuthorityConnectionIdentity: 'pairing',
            legacyAuthorityConnectionIdentity: 'legacy'
          },
          onActivitySettled,
          createRoutes: () => ({
            retain: async () => page.route,
            suspend: () => {},
            reconnect: async () => {},
            retire: async () => {},
            close: async () => {}
          }),
          createExecutor: () => page.executor,
          createHost: (_input, callbacks) =>
            new PairedRuntimeBrowserClientHost({
              ...callbacks,
              connection,
              authorityRuntimeId,
              browserHostClientId: WINDOWS,
              hostCapabilities: [
                'webview',
                'page-initialization-commit-v1',
                'page-initialization-lazy-v1',
                'automation-v1'
              ],
              pageReconciliationProtocolVersion: 1,
              acquireInitialization: (event) => page.executor.acquireInitialization(event)
            })
        })
      }
    })
  let registry: ReturnType<typeof newRegistry> | null = null
  const restart = async () => {
    await registry?.close()
    const host = await hosts.resolve('env-1')
    registry = newRegistry(pairedRuntimeConnectionFromOffer(host!.pairing))
  }
  hosts.hostsBrowserPage = (environmentId, page) =>
    registry?.hostsPage(environmentId, page) ?? false
  hosts.prepareBrowserHost = async () => {
    await registry!.start({ environmentId: 'env-1', pairingRevision: 1, authorityRuntimeId })
    return { kind: 'client', browserHostClientId: WINDOWS }
  }
  hosts.openHostedBrowserPage = async (environmentId, page, signal) =>
    (await registry!.whenHostsPage(environmentId, page, signal)) && wakeBrowserClientPage(page)
  cleanups.push(async () => registry?.close())
  return { restart, guests }
}

async function pairedMac() {
  servePagesHeadless()
  const { runtime, workspace } = await rig()
  const relay = await startRelayTopology(cleanups, {
    hostRuntime: runtime,
    methods: [
      ...BROWSER_CORE_METHODS,
      ...BROWSER_CLIENT_HOST_METHODS,
      ...SESSION_TAB_METHODS,
      ...BROWSER_SCREENCAST_METHODS
    ]
  })
  const { hosts } = relay.desktop['mobileDesktopRelay']!['options']
  const host = (await hosts.resolve('env-1'))!
  hosts.call = (_host, method, params) =>
    sendRemoteRuntimeRequestOnOwnSocket(
      pairedRuntimeConnectionFromOffer(host.pairing),
      method,
      params,
      5_000,
      undefined,
      undefined,
      undefined,
      ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES
    )
  const desktopRuntime = relay.desktop['runtime']
  const status = desktopRuntime.getStatus()
  const showWindow = () =>
    vi.spyOn(desktopRuntime, 'getStatus').mockReturnValue({
      ...status,
      capabilities: [...(status.capabilities ?? []), 'browser.screencast.v1']
    })
  const windows = windowsBrowserHost(hosts, runtime.getRuntimeId())
  await windows.restart()
  await hosts.prepareBrowserHost!(host, true)
  const worktree = `id:${workspace}`
  const created = await hosts.call(host, 'browser.tabCreate', {
    worktree,
    url: 'https://example.com/',
    activate: false,
    placement: { kind: 'client', browserHostClientId: WINDOWS }
  })
  const { browserPageId: page } = z
    .object({ result: z.looseObject({ browserPageId: z.string() }) })
    .parse(created).result
  const mac = await relay.client('Mac')
  const stream = async (id: string, tags?: Record<string, unknown>) => {
    const params = { worktree, page, format: 'jpeg' }
    mac.send(id, 'browser.screencast', params, undefined, undefined, undefined, tags)
    return mac.next(id)
  }
  return { hosts, stream, windows, showWindow, desktopRuntimeId: status.runtimeId }
}

it('opens the page on the desktop that renders it when that desktop restarted', async () => {
  const { stream, windows, showWindow, desktopRuntimeId } = await pairedMac()
  showWindow()
  await windows.restart()
  // The desktop answers from its own window; without an engine here that is as far as it gets.
  expect(await stream('first')).toMatchObject({
    error: { code: 'browser_unavailable' },
    _meta: { runtimeId: desktopRuntimeId }
  })
  expect(windows.guests.at(-1)?.mountPage).toHaveBeenCalledOnce()
})

it('says why when that desktop has no window, and wakes no stopped host for a background call', async () => {
  const { hosts, stream, windows, showWindow } = await pairedMac()
  await windows.restart()
  expect(await stream('no-window')).toMatchObject({
    error: { code: 'relayed_browser_page_no_window' }
  })
  showWindow()
  const { resolve } = hosts
  const started = vi.fn(resolve)
  hosts.resolve = async (environmentId, method, signal, background, ...rest) => {
    if (background) {
      throw Object.assign(new Error('The WSL host is stopped.'), { code: 'wsl_host_stopped' })
    }
    return started(environmentId, method, signal, background, ...rest)
  }
  expect(await stream('background', { idlePassive: true })).toMatchObject({ ok: false })
  expect(started).not.toHaveBeenCalled()
  expect(windows.guests).toHaveLength(1)
})
