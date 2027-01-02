import { MessageChannel, type MessagePort as WorkerMessagePort } from 'node:worker_threads'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { BackendPortRpc, type BackendPort } from '#shared/backend/backend-port-rpc'
import {
  DESKTOP_BROWSER_BRIDGE_NOT_FORWARDED_CODE,
  DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE
} from '#shared/browser/client-hosting/desktop-browser-bridge-protocol'
import { handleBrowserCommand } from '../../backend-desktop/backend-browser-command-handler'
import type { RuntimeBrowserCommands } from '../../runtime/browser/commands/browser-commands'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { executeDesktopBrowserBridgeRequest } from './desktop-browser-bridge-executor'
import { DesktopBrowserBridgeHostFiles } from './desktop-browser-bridge-host-files'
import {
  createDesktopBrowserBridgeRpcDispatcher,
  dispatchDesktopBrowserBridgeRpc
} from './desktop-browser-bridge-rpc-dispatcher'

function bridge() {
  const runtime = new OrcaRuntimeService(null)
  const tabList = vi.spyOn(runtime, 'browserTabList').mockResolvedValue({ tabs: [] })
  const cookieGet = vi
    .spyOn(runtime, 'browserCookieGet')
    .mockRejectedValue(new Error('unreachable'))
  const dispatcher = createDesktopBrowserBridgeRpcDispatcher(runtime)
  const tabCreate = vi
    .spyOn(runtime.parts.browser, 'browserTabCreate')
    .mockRejectedValue(new Error('unreachable'))
  const dispatch = vi.fn((method: string, params: Record<string, unknown>) =>
    dispatchDesktopBrowserBridgeRpc(dispatcher, method, params)
  )
  const hostFiles = new DesktopBrowserBridgeHostFiles({
    stagingRoot: path.join(tmpdir(), `orca-bridge-test-${process.pid}`),
    hostLabel: () => 'host'
  })
  const execute = (method: string, signal?: AbortSignal, params: Record<string, unknown> = {}) =>
    executeDesktopBrowserBridgeRequest(
      { type: 'request', requestId: 'r1', method, workspaceId: 'wt-1', params },
      {
        environmentId: 'env-1',
        targetId: 'ssh-1',
        hostLabel: 'host',
        resolveWorkspace: async () => 'wt-1',
        worktreeIdForPage: () => null,
        markWorkspaceDriven: () => {},
        isHostBrowsingRouted: () => true,
        isGuestRoutedThroughHost: () => true,
        dispatch,
        hostFiles,
        audit: () => {}
      },
      signal
    )
  return { dispatcher, dispatch, execute, tabList, cookieGet, tabCreate }
}

describe('desktop browser bridge restricted dispatcher', () => {
  it('does not register browser methods outside the allowlist', async () => {
    const { dispatcher, execute, dispatch, cookieGet } = bridge()
    const refused = await execute('browser.cookie.get')
    expect(refused).toMatchObject({
      ok: false,
      error: { code: DESKTOP_BROWSER_BRIDGE_NOT_FORWARDED_CODE }
    })
    expect(dispatch).not.toHaveBeenCalled()
    // Load the shared browser group, then a misrouted call that skips the executor allowlist still finds nothing.
    await execute('browser.tabList')
    const misrouted = await dispatcher.dispatch(
      { id: 'req', authToken: '', method: 'browser.cookie.get', params: {} },
      { caller: { kind: 'local-cli' } }
    )
    expect(misrouted).toMatchObject({ ok: false, error: { code: 'method_not_found' } })
    expect(cookieGet).not.toHaveBeenCalled()
  })

  it('refuses an allowed method once the bridge is revoked', async () => {
    const { execute, dispatch, tabList } = bridge()
    const revoked = new AbortController()
    revoked.abort()
    const outcome = await execute('browser.tabList', revoked.signal)
    expect(outcome).toMatchObject({
      ok: false,
      error: { code: DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE }
    })
    expect(dispatch).not.toHaveBeenCalled()
    expect(tabList).not.toHaveBeenCalled()
  })

  it('refuses a command whose bridge is revoked while its lazy group loads', async () => {
    const { dispatcher, execute, tabCreate } = bridge()
    const revoked = new AbortController()
    const load = dispatcher.ensureMethodLoaded.bind(dispatcher)
    vi.spyOn(dispatcher, 'ensureMethodLoaded').mockImplementation(async (method) => {
      const loading = load(method)
      revoked.abort()
      return await loading
    })
    const dispatchAfterLoad = vi.spyOn(dispatcher, 'dispatch')
    const outcome = await execute('browser.tabCreate', revoked.signal)
    expect(outcome).toMatchObject({
      ok: false,
      error: { code: DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE }
    })
    expect(dispatchAfterLoad).not.toHaveBeenCalled()
    expect(tabCreate).not.toHaveBeenCalled()
  })

  it('resolves a copied workspace tab id to its page id without leaking out-of-scope pages', async () => {
    const { dispatch } = bridge()
    const hostFiles = new DesktopBrowserBridgeHostFiles({
      stagingRoot: path.join(tmpdir(), `orca-bridge-alias-test-${process.pid}`),
      hostLabel: () => 'host'
    })
    const seenPages: (string | null)[] = []
    const ok = await executeDesktopBrowserBridgeRequest(
      {
        type: 'request',
        requestId: 'r-alias-ok',
        method: 'browser.tabShow',
        params: { page: 'tab-uuid-1' }
      },
      {
        environmentId: 'env-1',
        targetId: 'ssh-1',
        hostLabel: 'host',
        resolvePageAlias: async (page) => (page === 'tab-uuid-1' ? 'page-uuid-1' : page),
        resolveWorkspace: async ({ page }) => {
          seenPages.push(page)
          return page === 'page-uuid-1' ? 'wt-1' : null
        },
        worktreeIdForPage: () => null,
        markWorkspaceDriven: () => {},
        isHostBrowsingRouted: () => true,
        isGuestRoutedThroughHost: () => true,
        dispatch: vi.fn(async (_method, params) => ({
          id: 'req',
          ok: true as const,
          result: params,
          _meta: { runtimeId: 'rt-1' }
        })),
        hostFiles,
        audit: () => {}
      }
    )
    expect(seenPages).toEqual(['page-uuid-1'])
    expect(ok).toEqual({ ok: true, result: { page: 'page-uuid-1', worktree: 'id:wt-1' } })

    const forbidden = await executeDesktopBrowserBridgeRequest(
      {
        type: 'request',
        requestId: 'r-alias-denied',
        method: 'browser.tabShow',
        params: { page: 'local-tab-uuid' }
      },
      {
        environmentId: 'env-1',
        targetId: 'ssh-1',
        hostLabel: 'host',
        resolvePageAlias: async () => 'secret-local-page-uuid',
        resolveWorkspace: async () => null,
        worktreeIdForPage: () => null,
        markWorkspaceDriven: () => {},
        isHostBrowsingRouted: () => true,
        isGuestRoutedThroughHost: () => true,
        dispatch,
        hostFiles,
        audit: () => {}
      }
    )
    expect(forbidden).toMatchObject({
      ok: false,
      error: { code: 'browser_tab_not_found', message: 'Browser page local-tab-uuid was not found' }
    })
  })

  it('refuses a late or revoked bridge command ID instead of running unrestricted', async () => {
    const { dispatchHostedBridgeCommand } =
      await import('../../backend-desktop/backend-bridge-commands')
    const {
      runInRemoteCliBrowserScope,
      remoteCliBrowserScopeWorkspaceId,
      remoteCliBrowserScopeController
    } = await import('../../runtime/desktop-browser-bridge/remote-cli-browser-scope')
    const wrap = (port: WorkerMessagePort): BackendPort => ({
      postMessage: (message) => port.postMessage(message),
      onMessage(listener) {
        port.on('message', listener)
        return () => port.off('message', listener)
      },
      onClose(listener) {
        port.on('close', listener)
        return () => port.off('close', listener)
      },
      close: () => port.close()
    })
    const { port1, port2 } = new MessageChannel()
    const runs: (string | undefined)[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only browserEval runs in this test.
    const commands = {
      browserEval: async () =>
        runs.push(
          `${remoteCliBrowserScopeWorkspaceId()}:${remoteCliBrowserScopeController()?.targetId}`
        )
    } as unknown as RuntimeBrowserCommands
    const main = new BackendPortRpc(wrap(port1), 'main', (_, request, signal, connection) =>
      handleBrowserCommand(request, signal, connection, async () => commands)
    )
    let late: unknown
    const core: BackendPortRpc = new BackendPortRpc(wrap(port2), 'core', async (_, call) => {
      if (!call || typeof call !== 'object' || !('commandId' in call)) {
        throw new Error('Missing scope')
      }
      late = {
        command: 'browserEval',
        args: [{ expression: '1' }],
        bridgeCommandId: call.commandId
      }
      return core.call('command', late)
    })
    try {
      await runInRemoteCliBrowserScope(
        'ws-host-a',
        () =>
          dispatchHostedBridgeCommand(
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Test stub returns the RPC response for bridgeDispatch.
            (req, sig) => main.call('hosted', req, sig) as Promise<never>,
            'browser.eval',
            {}
          ),
        new AbortController().signal,
        undefined,
        undefined,
        { targetId: 'target-a', environmentId: 'env-a', hostLabel: 'Host A' }
      )
      await expect(core.call('command', late)).resolves.toMatchObject({
        ok: false,
        code: DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE
      })
      expect(runs).toEqual(['ws-host-a:target-a'])
    } finally {
      main.close()
      core.close()
    }
  })

  it('compares bridgeAllowed per host stop revision and fences stale or older snapshots', async () => {
    const {
      allowDesktopBrowserBridgeHost,
      copyDesktopBrowserBridgeStops,
      desktopBrowserBridgeStopRevision,
      desktopBrowserBridgeStops,
      isDesktopBrowserBridgeHostStopped,
      setDesktopBrowserBridgeHostStopped
    } = await import('../../runtime/desktop-browser-bridge/desktop-browser-bridge-reconcile')

    setDesktopBrowserBridgeHostStopped('host-a', true)
    const revA = desktopBrowserBridgeStopRevision('host-a')!
    setDesktopBrowserBridgeHostStopped('host-b', true)
    const revB = desktopBrowserBridgeStopRevision('host-b')!
    expect(revB).toBeGreaterThan(revA)

    allowDesktopBrowserBridgeHost('host-a', revA)
    expect(isDesktopBrowserBridgeHostStopped('host-a')).toBe(false)
    expect(isDesktopBrowserBridgeHostStopped('host-b')).toBe(true)

    setDesktopBrowserBridgeHostStopped('host-b', true)
    const revB2 = desktopBrowserBridgeStopRevision('host-b')!
    expect(revB2).toBeGreaterThan(revB)
    allowDesktopBrowserBridgeHost('host-b', revB)
    expect(isDesktopBrowserBridgeHostStopped('host-b')).toBe(true)

    const newer = desktopBrowserBridgeStops()
    copyDesktopBrowserBridgeStops({ stopped: [], revision: newer.revision - 1 })
    expect(isDesktopBrowserBridgeHostStopped('host-b')).toBe(true)
    allowDesktopBrowserBridgeHost('host-b', revB2)
    expect(isDesktopBrowserBridgeHostStopped('host-b')).toBe(false)
  })

  it('releases held input and withdraws queued bridged work on Stop even with live backend connection', async () => {
    const { AgentPageCommands } = await import('../agent-browser/command-queue/agent-page-commands')
    const { AgentPageQueues } = await import('../agent-browser/command-queue/agent-page-queues')
    const { trackRemoteCliInput } =
      await import('../routing/input-ownership/remote-cli-page-admission')
    const { runInRemoteCliBrowserScope } =
      await import('../../runtime/desktop-browser-bridge/remote-cli-browser-scope')
    const { runWithBrowserRpcCall } = await import('../../runtime/rpc/callers/active-call')

    const destroyed: string[] = []
    const sentKeys: Record<string, unknown>[] = []
    const entered = Promise.withResolvers<void>()
    const releaseRun = Promise.withResolvers<void>()
    const backendConn = new AbortController()
    const hostStop = new AbortController()
    const fakeWc = {
      id: 42,
      isDestroyed: () => false,
      getType: () => 'window',
      once: () => {},
      off: () => {},
      debugger: {
        isAttached: () => true,
        attach: () => {},
        detach: () => {},
        on: () => {},
        once: () => {},
        off: () => {},
        sendCommand: async (_method: string, params: Record<string, unknown>) => {
          sentKeys.push(params)
          return {}
        }
      }
    }
    const fakeHost: ConstructorParameters<typeof AgentPageCommands>[0] = {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only control/paintHolds hooks exercised by enqueueTargetedCommand are needed.
      browserManager: {
        control: {
          beginAgentCommand: () => ({ agent: true, run: <T>(fn: () => T) => fn(), end: () => {} }),
          runPageCommand: <T>(_pageId: string, _caller: unknown, fn: () => T) => fn(),
          guardUserFocusForAgentInput: () => () => {}
        },
        getGuestWebContentsId: () => 42,
        paintHolds: { holdGuestActive: () => () => {} }
      } as unknown as ConstructorParameters<typeof AgentPageCommands>[0]['browserManager'],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Action effects are disabled when reportEffects is false.
      effects: { hostFor: () => ({}) as never },
      interceptRoutes: { deliverPageCommand: (_s, _t, _o, fn) => fn() },
      pages: {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Stub exposes only debugger.sendCommand for keyUp release.
        getWebContents: () => fakeWc as unknown as Electron.WebContents,
        livePageUrls: () => ['https://example.test/']
      },
      queues: new AgentPageQueues(),
      refPages: { assertElementTargets: () => {} },
      sessions: {
        assertCommandAdmission: () => {},
        ensure: async () => {},
        destroy: async (name) => {
          destroyed.push(name)
          releaseRun.reject(new Error('helper retired'))
        }
      },
      targets: { resolveCommandTarget: () => ({ browserPageId: 'page-1', webContentsId: 42 }) }
    }
    const cmds = new AgentPageCommands(fakeHost)
    const rpcCall = {
      caller: { kind: 'local-cli' as const },
      mobileFiles: false,
      agentSessionId: undefined
    }

    const first = runWithBrowserRpcCall(rpcCall, backendConn.signal, () =>
      runInRemoteCliBrowserScope(
        'ws-1',
        () =>
          cmds.enqueueTargetedCommand('ws-1', 'page-1', async () => {
            await trackRemoteCliInput(
              42,
              'Input.dispatchKeyEvent',
              { type: 'keyDown', key: 'a', code: 'KeyA' },
              async () => {}
            )
            entered.resolve()
            await releaseRun.promise
            return 'ok'
          }),
        hostStop.signal,
        () => true,
        hostStop.signal
      )
    )
    await entered.promise
    const queued = runWithBrowserRpcCall(rpcCall, backendConn.signal, () =>
      runInRemoteCliBrowserScope(
        'ws-1',
        () => cmds.enqueueTargetedCommand('ws-1', 'page-1', async () => 'second'),
        hostStop.signal,
        () => true,
        hostStop.signal
      )
    )

    hostStop.abort()
    await expect(queued).rejects.toMatchObject({ code: DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE })
    await expect(first).rejects.toMatchObject({ code: DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE })
    expect(destroyed).toContain('orca-tab-page-1')
    expect(sentKeys).toContainEqual(
      expect.objectContaining({ type: 'keyUp', key: 'a', code: 'KeyA' })
    )
  })
})
