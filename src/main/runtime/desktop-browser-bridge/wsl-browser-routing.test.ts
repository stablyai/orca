import { afterEach, describe, expect, it, vi } from 'vitest'
import { BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY } from '../../../shared/browser/client-hosting/browser-client-automation-protocol'
import {
  DESKTOP_BROWSER_BRIDGE_RUNTIME_CAPABILITY,
  DESKTOP_BROWSER_BRIDGE_SET_UNROUTED_STATUS_METHOD,
  DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE,
  DESKTOP_BROWSER_BRIDGE_UNROUTED_CODE
} from '../../../shared/browser/client-hosting/desktop-browser-bridge-protocol'
import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '../../../shared/remote-runtime/cli-agent-caller-capability'
import { ORCAD_MANAGED_ACTIVATION_ROOT_ENV } from '../../../shared/remote-runtime/serve-supervisor/orcad-managed-launch-env'
import { ORCAD_WSL_HOST_ENV } from '../../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'
import { BROWSER_UNAVAILABLE_ERROR_CODE } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { BrowserError } from '../../browser/browser-error'
import { orcadClientPageCommand } from '../../orcad/browser-providers/orcad-client-page-commands'
import { explainMissingEngineTab } from '../../orcad/browser-providers/orcad-hidden-engine-refusal'
import { BROWSER_HOST_WEBVIEW_CAPABILITY } from '../browser-host/leases/browser-host-capability-selection'
import { getBrowserHostLeaseRegistry } from '../browser-host/leases/browser-host-lease-registry-instance'
import { getBrowserHostRequestRegistry } from '../browser-host/leases/browser-host-request-registry'
import {
  browserUnavailableError,
  setRuntimeBrowserCommandsFactory,
  setRuntimeBrowserUnavailableCause
} from '../browser/installation/runtime-browser-commands-factory'
import { OrcaRuntimeService } from '../orca-runtime'
import { LOCAL_CLI_RPC_CALLER } from '../rpc/callers/rpc-caller-identity'
import { RpcDispatcher } from '../rpc/dispatcher'
import { BROWSER_CORE_METHODS } from '../rpc/methods/browser/browser-core'
import { DESKTOP_BROWSER_BRIDGE_RPC_METHODS } from '../rpc/methods/browser/desktop-browser-bridge'
import {
  getDesktopBrowserBridgeRegistry,
  isManagedDesktopBrowserBridgeHostEnv,
  setDesktopBrowserBridgeHostEnabled
} from './desktop-browser-bridge-registry'

const WORKSPACE = { id: 'wt-wsl-1', path: '/home/user/repo', isMain: true, isFolder: false }

function rpc(id: string, method: string, params: Record<string, unknown>) {
  return { id, authToken: 'test-token', method, params }
}

function installEngineFreeOrcadCommands(): void {
  const engineAvailable = (): boolean => false
  setRuntimeBrowserCommandsFactory(
    (host) => {
      const target = Object.create(null)
      return new Proxy(target, {
        get: (_t, property) => {
          if (property === 'then' || typeof property !== 'string') {
            return undefined
          }
          const forward = (): never => {
            throw browserUnavailableError()
          }
          return orcadClientPageCommand(host, property, forward, engineAvailable) ?? forward
        }
      })
    },
    {
      headless: true,
      clientHostingWithoutEngine: true,
      limitsClientPagesToDefaultProfile: true,
      isAvailable: engineAvailable
    }
  )
  setRuntimeBrowserUnavailableCause({ reason: 'unconfigured' })
}

function createRuntime(): { runtime: OrcaRuntimeService; dispatcher: RpcDispatcher } {
  const runtime = new OrcaRuntimeService(null)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the resolved workspace id is read by browser routing.
  vi.spyOn(runtime, 'resolveBrowserWorkspace').mockResolvedValue(WORKSPACE as never)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the resolved workspace id is read by browser routing.
  vi.spyOn(runtime, 'resolveWorkspaceSelector').mockResolvedValue(WORKSPACE as never)
  vi.spyOn(runtime, 'resolveBrowserNetworkExecutionHostForWorktree').mockResolvedValue({
    kind: 'native',
    runtimeId: runtime.getRuntimeId(),
    revision: 1
  })
  const dispatcher = new RpcDispatcher({
    runtime,
    methods: [...BROWSER_CORE_METHODS, ...DESKTOP_BROWSER_BRIDGE_RPC_METHODS]
  })
  return { runtime, dispatcher }
}

function connectVolunteerDesktop(
  runtime: OrcaRuntimeService,
  pairedDeviceId = 'windows-desktop-1'
): { disconnect: () => void; createdPages: string[]; navigatedUrls: string[] } {
  const createdPages: string[] = []
  const navigatedUrls: string[] = []
  const requests = getBrowserHostRequestRegistry(runtime)
  const leases = getBrowserHostLeaseRegistry(runtime)
  let leaseDetach: (() => void) | undefined

  const unregister = requests.register({
    pairedDeviceId,
    emit: (event) => {
      if (event.type !== 'browserHostRequested') {
        return
      }
      const handle = leases.attach({
        browserHostClientId: 'desktop-browser-host-1',
        connectionId: 'desktop-conn-1',
        pairedDeviceId,
        pageCommandProtocolVersion: 1,
        pageInventoryProtocolVersion: 1,
        pageInventory: [],
        pageReconciliationProtocolVersion: 1,
        hostCapabilities: [
          BROWSER_HOST_WEBVIEW_CAPABILITY,
          BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY
        ]
      })
      leaseDetach = () => handle.disconnect()
      const identity = {
        authorityEpoch: handle.lease.authorityEpoch,
        browserHostClientId: handle.lease.browserHostClientId,
        browserHostGeneration: handle.lease.browserHostGeneration,
        connectionId: 'desktop-conn-1',
        pairedDeviceId
      }
      leases.attachCommandDelivery(identity, (event) => {
        const settleIdentity = {
          ...identity,
          authorityRuntimeId: handle.lease.authorityRuntimeId
        }
        const { type: _type, command, ...settleBase } = event
        queueMicrotask(() => {
          if (command.type === 'createPage') {
            createdPages.push(event.browserPageId)
            leases.settleClientPageCommand(settleIdentity, {
              ...settleBase,
              result: { status: 'completed' }
            })
          } else if (command.type === 'navigate') {
            navigatedUrls.push(command.url)
            leases.settleClientPageCommand(settleIdentity, {
              ...settleBase,
              result: { status: 'completed' }
            })
          } else if (command.type === 'automation') {
            leases.settleClientPageCommand(settleIdentity, {
              ...settleBase,
              result: {
                status: 'completed',
                value: { snapshot: 'desktop-page', method: command.method }
              }
            })
          }
        })
      })
      requests.settle(
        { pairedDeviceId },
        { requestId: event.requestId, browserHostClientId: handle.lease.browserHostClientId }
      )
    }
  })

  return {
    createdPages,
    navigatedUrls,
    disconnect: () => {
      unregister()
      leaseDetach?.()
    }
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  setRuntimeBrowserCommandsFactory(null)
  setRuntimeBrowserUnavailableCause(null)
  setDesktopBrowserBridgeHostEnabled(false)
})

describe('WSL managed host browser routing (#52523)', () => {
  it('enables the desktop browser bridge only on managed SSH hosts, never WSL or user-started servers', () => {
    expect(
      isManagedDesktopBrowserBridgeHostEnv({
        [ORCAD_MANAGED_ACTIVATION_ROOT_ENV]: '/home/user/.orca/orcad'
      })
    ).toBe(true)
    expect(
      isManagedDesktopBrowserBridgeHostEnv({
        [ORCAD_MANAGED_ACTIVATION_ROOT_ENV]: '/home/user/.orca/orcad',
        [ORCAD_WSL_HOST_ENV]: '1'
      })
    ).toBe(false)
    expect(isManagedDesktopBrowserBridgeHostEnv({})).toBe(false)
  })

  it('serves local WSL CLI browser commands through a connected volunteer desktop before any tab is opened', async () => {
    setDesktopBrowserBridgeHostEnabled(
      isManagedDesktopBrowserBridgeHostEnv({
        [ORCAD_MANAGED_ACTIVATION_ROOT_ENV]: '/home/user/.orca/orcad',
        [ORCAD_WSL_HOST_ENV]: '1'
      })
    )
    installEngineFreeOrcadCommands()
    const { runtime, dispatcher } = createRuntime()
    const desktop = connectVolunteerDesktop(runtime)

    // Status omits desktopBridge capability and false browser_unavailable degradation while volunteer is connected.
    const connectedStatus = runtime.getStatus()
    expect(connectedStatus.capabilities).not.toContain(DESKTOP_BROWSER_BRIDGE_RUNTIME_CAPABILITY)
    expect(connectedStatus.degradations).toBeUndefined()

    // Queries before any tab is open work against the volunteer host instead of failing with bridge/unavailable errors.
    await expect(
      dispatcher.dispatch(rpc('1', 'browser.tabList', { worktree: WORKSPACE.path }), {
        caller: LOCAL_CLI_RPC_CALLER
      })
    ).resolves.toMatchObject({ ok: true, result: { tabs: [] } })

    await expect(
      dispatcher.dispatch(rpc('2', 'browser.tabCurrent', { worktree: WORKSPACE.path }), {
        caller: LOCAL_CLI_RPC_CALLER
      })
    ).resolves.toMatchObject({ ok: false, error: { code: 'browser_no_tab' } })

    await expect(
      dispatcher.dispatch(rpc('3', 'browser.snapshot', { worktree: WORKSPACE.path }), {
        caller: LOCAL_CLI_RPC_CALLER
      })
    ).resolves.toMatchObject({ ok: false, error: { code: 'browser_no_tab' } })

    await expect(
      dispatcher.dispatch(rpc('4', 'browser.snapshot', { page: 'missing-page' }), {
        caller: LOCAL_CLI_RPC_CALLER
      })
    ).resolves.toMatchObject({ ok: false, error: { code: 'browser_tab_not_found' } })

    await expect(
      dispatcher.dispatch(rpc('5', 'browser.tabClose', { worktree: WORKSPACE.path }), {
        caller: LOCAL_CLI_RPC_CALLER
      })
    ).resolves.toMatchObject({ ok: false, error: { code: 'browser_no_tab' } })

    // Explicit --headless without local Chromium reports browser_unavailable, never SSH bridge settings.
    await expect(
      dispatcher.dispatch(
        rpc('6', 'browser.tabCreate', {
          worktree: WORKSPACE.path,
          url: 'https://example.com',
          placement: { kind: 'server' }
        }),
        { caller: LOCAL_CLI_RPC_CALLER }
      )
    ).resolves.toMatchObject({ ok: false, error: { code: BROWSER_UNAVAILABLE_ERROR_CODE } })

    // First tab create asks the volunteer desktop, attaches a lease, and opens the tab.
    const created = await dispatcher.dispatch(
      rpc('7', 'browser.tabCreate', { worktree: WORKSPACE.path, url: 'https://example.com' }),
      { caller: LOCAL_CLI_RPC_CALLER }
    )
    expect(created).toEqual(expect.objectContaining({ ok: true }))
    const browserPageId =
      created.ok &&
      typeof created.result === 'object' &&
      created.result !== null &&
      'browserPageId' in created.result &&
      typeof created.result.browserPageId === 'string'
        ? created.result.browserPageId
        : ''
    expect(browserPageId).not.toBe('')
    expect(desktop.createdPages).toEqual([browserPageId])
    expect(desktop.navigatedUrls).toEqual(['https://example.com'])

    // Subsequent list and snapshot drive the desktop-hosted page.
    await expect(
      dispatcher.dispatch(rpc('8', 'browser.tabList', { worktree: WORKSPACE.path }), {
        caller: LOCAL_CLI_RPC_CALLER
      })
    ).resolves.toMatchObject({
      ok: true,
      result: { tabs: [expect.objectContaining({ browserPageId, url: 'https://example.com' })] }
    })

    await expect(
      dispatcher.dispatch(rpc('9', 'browser.snapshot', { worktree: WORKSPACE.path }), {
        caller: LOCAL_CLI_RPC_CALLER
      })
    ).resolves.toMatchObject({
      ok: true,
      result: { snapshot: 'desktop-page', method: 'browser.snapshot' }
    })

    // Disconnecting the desktop restores the honest browser_unavailable status degradation.
    desktop.disconnect()
    expect(runtime.getStatus().degradations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: BROWSER_UNAVAILABLE_ERROR_CODE, reason: 'unconfigured' })
      ])
    )
  })

  it('routes paired CLI (--environment wsl:<distro>) tab create to the volunteer desktop while keeping UI callers server-scoped', async () => {
    setDesktopBrowserBridgeHostEnabled(false)
    installEngineFreeOrcadCommands()
    const { runtime, dispatcher } = createRuntime()
    const desktop = connectVolunteerDesktop(runtime)

    // Non-agent paired caller (e.g. desktop UI on "Server (streamed)" or mobile) omitting placement does not bounce to client host.
    await expect(
      dispatcher.dispatch(
        rpc('ui-1', 'browser.tabCreate', { worktree: WORKSPACE.path, url: 'https://example.com' }),
        { clientKind: 'runtime', pairedDeviceId: 'windows-desktop-1' }
      )
    ).resolves.toMatchObject({ ok: false, error: { code: BROWSER_UNAVAILABLE_ERROR_CODE } })

    // Paired CLI caller (`--environment wsl:<distro>`) sends CLI_AGENT_CALLER_CLIENT_CAPABILITY and opens on the volunteer desktop.
    const created = await dispatcher.dispatch(
      rpc('cli-1', 'browser.tabCreate', { worktree: WORKSPACE.path, url: 'https://example.com' }),
      {
        clientKind: 'runtime',
        pairedDeviceId: 'windows-desktop-1',
        clientCapabilities: [CLI_AGENT_CALLER_CLIENT_CAPABILITY]
      }
    )
    expect(created).toEqual(expect.objectContaining({ ok: true }))
    expect(desktop.createdPages).toHaveLength(1)

    desktop.disconnect()
  })

  it('preserves managed SSH bridge refusals when disabled and forwards when attached', async () => {
    setDesktopBrowserBridgeHostEnabled(
      isManagedDesktopBrowserBridgeHostEnv({
        [ORCAD_MANAGED_ACTIVATION_ROOT_ENV]: '/home/user/.orca/orcad'
      })
    )
    installEngineFreeOrcadCommands()
    const { runtime, dispatcher } = createRuntime()

    // SSH host with no bridge attachment and no volunteer still refuses local CLI with desktop_browser_bridge_unavailable.
    expect(runtime.getStatus().capabilities).toContain(DESKTOP_BROWSER_BRIDGE_RUNTIME_CAPABILITY)
    expect(runtime.getStatus().degradations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: BROWSER_UNAVAILABLE_ERROR_CODE, reason: 'unconfigured' })
      ])
    )
    await expect(
      dispatcher.dispatch(rpc('ssh-1', 'browser.tabList', { worktree: WORKSPACE.path }), {
        caller: LOCAL_CLI_RPC_CALLER
      })
    ).resolves.toMatchObject({
      ok: false,
      error: { code: DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE }
    })

    // Attaching the SSH desktop bridge clears the unconfigured degradation and forwards CLI commands.
    const bridge = getDesktopBrowserBridgeRegistry(runtime)
    const handle = bridge.attach({
      connectionId: 'ssh-desktop-conn',
      pairedDeviceId: 'ssh-desktop-1',
      emit: (event) => {
        if (event.type === 'request') {
          bridge.settle(
            { connectionId: 'ssh-desktop-conn', pairedDeviceId: 'ssh-desktop-1' },
            {
              attachmentId: handle.attachmentId,
              requestId: event.requestId,
              ok: true,
              result: { tabs: [{ browserPageId: 'ssh-page-1' }] }
            }
          )
        }
      }
    })
    expect(runtime.getStatus().degradations).toBeUndefined()
    await expect(
      dispatcher.dispatch(rpc('ssh-2', 'browser.tabList', { worktree: WORKSPACE.path }), {
        caller: LOCAL_CLI_RPC_CALLER
      })
    ).resolves.toMatchObject({
      ok: true,
      result: { tabs: [{ browserPageId: 'ssh-page-1' }] }
    })

    // Explicit broken local browser config is still reported even when a desktop bridge is attached.
    setRuntimeBrowserUnavailableCause({
      reason: 'executable_not_found',
      detail: '/missing/chromium'
    })
    expect(runtime.getStatus().degradations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: BROWSER_UNAVAILABLE_ERROR_CODE,
          reason: 'executable_not_found'
        })
      ])
    )

    handle.detach()
  })

  it('distinguishes This-device browser routing from denied permission without giving unrouted desktops command access', async () => {
    setDesktopBrowserBridgeHostEnabled(
      isManagedDesktopBrowserBridgeHostEnv({
        [ORCAD_MANAGED_ACTIVATION_ROOT_ENV]: '/home/user/.orca/orcad'
      })
    )
    installEngineFreeOrcadCommands()
    const { runtime, dispatcher } = createRuntime()

    const controlCaller = {
      clientKind: 'runtime' as const,
      connectionId: 'conn-unrouted',
      pairedDeviceId: 'device-unrouted'
    }
    const setUnrouted = (id: string, reason: 'global' | 'host' | 'both' | null) =>
      dispatcher.dispatch(
        rpc(id, DESKTOP_BROWSER_BRIDGE_SET_UNROUTED_STATUS_METHOD, { reason }),
        controlCaller
      )
    const tabList = (id: string) =>
      dispatcher.dispatch(rpc(id, 'browser.tabList', { worktree: WORKSPACE.path }), {
        caller: LOCAL_CLI_RPC_CALLER
      })

    // Unauthenticated/local-CLI callers cannot spoof desktop unrouted status.
    await expect(
      dispatcher.dispatch(
        rpc('unrouted-cli-spoof', DESKTOP_BROWSER_BRIDGE_SET_UNROUTED_STATUS_METHOD, {
          reason: 'global'
        }),
        { caller: LOCAL_CLI_RPC_CALLER }
      )
    ).resolves.toMatchObject({ ok: false })

    await expect(setUnrouted('unrouted-global', 'global')).resolves.toMatchObject({
      ok: true,
      result: { recorded: true }
    })

    // Unrouted desktop must never count as an active attachment or hide browser_unavailable degradation.
    expect(getDesktopBrowserBridgeRegistry(runtime).hasAttachment()).toBe(false)
    expect(runtime.getStatus().degradations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: BROWSER_UNAVAILABLE_ERROR_CODE, reason: 'unconfigured' })
      ])
    )

    // Local CLI gets desktop_browser_bridge_unrouted pointing straight to Settings › Browser › SSH workspaces.
    await expect(tabList('ssh-unrouted')).resolves.toMatchObject({
      ok: false,
      error: {
        code: DESKTOP_BROWSER_BRIDGE_UNROUTED_CODE,
        message: expect.stringContaining('Settings › Browser › SSH workspaces')
      }
    })

    // Updating the reason on the same connection replaces cleanly without wiping the new reason.
    await expect(setUnrouted('unrouted-both', 'both')).resolves.toMatchObject({
      ok: true,
      result: { recorded: true }
    })
    await expect(tabList('ssh-unrouted-both')).resolves.toMatchObject({
      ok: false,
      error: {
        code: DESKTOP_BROWSER_BRIDGE_UNROUTED_CODE,
        message: expect.stringContaining('Hosts browsing from this device instead')
      }
    })

    // A routed desktop takes precedence over an unrouted desktop without being shadowed.
    const bridge = getDesktopBrowserBridgeRegistry(runtime)
    const routedHandle = bridge.attach({
      connectionId: 'conn-routed',
      pairedDeviceId: 'device-routed',
      emit: (event) => {
        if (event.type === 'request') {
          bridge.settle(
            { connectionId: 'conn-routed', pairedDeviceId: 'device-routed' },
            {
              attachmentId: routedHandle.attachmentId,
              requestId: event.requestId,
              ok: true,
              result: { tabs: [{ browserPageId: 'routed-page-1' }] }
            }
          )
        }
      }
    })
    await expect(tabList('ssh-routed')).resolves.toMatchObject({
      ok: true,
      result: { tabs: [{ browserPageId: 'routed-page-1' }] }
    })

    // Detaching the routed desktop falls back to desktop_browser_bridge_unrouted;
    // disconnecting the control socket cleans up automatically and falls back to desktop_browser_bridge_unavailable.
    routedHandle.detach()
    await expect(tabList('ssh-unrouted-again')).resolves.toMatchObject({
      ok: false,
      error: { code: DESKTOP_BROWSER_BRIDGE_UNROUTED_CODE }
    })

    runtime.cleanupSubscriptionsForConnection(controlCaller.connectionId)
    await expect(tabList('ssh-disconnected')).resolves.toMatchObject({
      ok: false,
      error: { code: DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE }
    })

    // Explicit reason: null clears the recorded status without dropping the socket.
    await setUnrouted('unrouted-reopen', 'global')
    await expect(setUnrouted('unrouted-clear', null)).resolves.toMatchObject({
      ok: true,
      result: { recorded: false }
    })
    await expect(tabList('ssh-cleared')).resolves.toMatchObject({
      ok: false,
      error: { code: DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE }
    })

    // With a local headless engine installed, hiddenEngineTabRefusal and explainMissingEngineTab
    // still surface desktop_browser_bridge_unrouted through the runtime's browserHost adapter.
    setRuntimeBrowserCommandsFactory(
      (host) => {
        const target = Object.create(null)
        return new Proxy(target, {
          get: (_t, property) => {
            if (property === 'then' || typeof property !== 'string') {
              return undefined
            }
            const forward = (): unknown =>
              explainMissingEngineTab(host, () => {
                throw new BrowserError('browser_no_tab', 'No browser tab open in this worktree')
              })
            return (
              orcadClientPageCommand(
                host,
                property,
                forward,
                () => true,
                () => false
              ) ?? forward
            )
          }
        })
      },
      {
        headless: true,
        clientHostingWithoutEngine: true,
        limitsClientPagesToDefaultProfile: true,
        isAvailable: () => true
      }
    )
    const engineRuntime = createRuntime()
    const engineBridge = getDesktopBrowserBridgeRegistry(engineRuntime.runtime)
    engineBridge.setUnroutedReason('conn-engine', 'host')
    await expect(
      engineRuntime.dispatcher.dispatch(
        rpc('ssh-engine-create', 'browser.tabCreate', {
          worktree: WORKSPACE.path,
          url: 'https://example.com'
        }),
        { caller: LOCAL_CLI_RPC_CALLER }
      )
    ).resolves.toMatchObject({
      ok: false,
      error: {
        code: DESKTOP_BROWSER_BRIDGE_UNROUTED_CODE,
        message: expect.stringContaining('Hosts browsing from this device instead')
      }
    })
    await expect(
      engineRuntime.dispatcher.dispatch(
        rpc('ssh-engine-snap', 'browser.snapshot', { worktree: WORKSPACE.path }),
        { caller: LOCAL_CLI_RPC_CALLER }
      )
    ).resolves.toMatchObject({
      ok: false,
      error: {
        code: 'browser_no_tab',
        message: expect.stringContaining('Hosts browsing from this device instead')
      }
    })
    engineBridge.setUnroutedReason('conn-engine', null)
  })

  it('settles aborted paired CLI tab creates immediately with zero late preparation while surviving callers complete', async () => {
    setDesktopBrowserBridgeHostEnabled(false)
    installEngineFreeOrcadCommands()
    const { runtime, dispatcher } = createRuntime()
    const executionHostSpy = vi.spyOn(runtime, 'resolveBrowserNetworkExecutionHostForWorktree')
    const requests = getBrowserHostRequestRegistry(runtime)
    const leases = getBrowserHostLeaseRegistry(runtime)
    const createdPages: string[] = []
    let pendingRequestId: string | undefined
    const unregister = requests.register({
      pairedDeviceId: 'windows-desktop-1',
      emit: (event) => {
        if (event.type === 'browserHostRequested') {
          pendingRequestId = event.requestId
        }
      }
    })

    const canceledController = new AbortController()
    const survivingController = new AbortController()
    const cliOptions = {
      clientKind: 'runtime' as const,
      pairedDeviceId: 'windows-desktop-1',
      clientCapabilities: [CLI_AGENT_CALLER_CLIENT_CAPABILITY]
    }
    const canceledCall = dispatcher.dispatch(
      rpc('cancel-1', 'browser.tabCreate', {
        worktree: WORKSPACE.path,
        url: 'https://example.com'
      }),
      { ...cliOptions, signal: canceledController.signal }
    )
    const survivingCall = dispatcher.dispatch(
      rpc('keep-1', 'browser.tabCreate', { worktree: WORKSPACE.path, url: 'https://example.com' }),
      { ...cliOptions, signal: survivingController.signal }
    )

    await vi.waitFor(() => {
      expect(pendingRequestId).toBeDefined()
    })
    canceledController.abort(new DOMException('client disconnected', 'AbortError'))
    const canceledReply = await canceledCall
    expect(canceledReply.ok).toBe(false)
    expect(executionHostSpy).toHaveBeenCalledTimes(0)

    const handle = leases.attach({
      browserHostClientId: 'desktop-browser-host-late',
      connectionId: 'desktop-conn-late',
      pairedDeviceId: 'windows-desktop-1',
      pageCommandProtocolVersion: 1,
      pageInventoryProtocolVersion: 1,
      pageInventory: [],
      pageReconciliationProtocolVersion: 1,
      hostCapabilities: [BROWSER_HOST_WEBVIEW_CAPABILITY, BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY]
    })
    const identity = {
      authorityRuntimeId: handle.lease.authorityRuntimeId,
      authorityEpoch: handle.lease.authorityEpoch,
      browserHostClientId: handle.lease.browserHostClientId,
      browserHostGeneration: handle.lease.browserHostGeneration,
      connectionId: 'desktop-conn-late',
      pairedDeviceId: 'windows-desktop-1'
    }
    leases.attachCommandDelivery(identity, (event) => {
      const { type: _type, command, ...settleBase } = event
      queueMicrotask(() => {
        if (command.type === 'createPage') {
          createdPages.push(event.browserPageId)
        }
        leases.settleClientPageCommand(identity, {
          ...settleBase,
          result: { status: 'completed' }
        })
      })
    })
    requests.settle(
      { pairedDeviceId: 'windows-desktop-1' },
      { requestId: pendingRequestId!, browserHostClientId: handle.lease.browserHostClientId }
    )

    const survivingReply = await survivingCall
    expect(survivingReply).toEqual(expect.objectContaining({ ok: true }))
    // Only the surviving caller prepared an execution host and created a page.
    expect(executionHostSpy).toHaveBeenCalledTimes(1)
    expect(createdPages).toHaveLength(1)

    unregister()
    handle.release()
  })

  it('tracks active paired page hosts in O(1) across lease attach, reconnect grace, restore, and release', () => {
    setDesktopBrowserBridgeHostEnabled(false)
    installEngineFreeOrcadCommands()
    const { runtime } = createRuntime()
    const leases = getBrowserHostLeaseRegistry(runtime)

    expect(runtime.getStatus().degradations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: BROWSER_UNAVAILABLE_ERROR_CODE, reason: 'unconfigured' })
      ])
    )

    const first = leases.attach({
      browserHostClientId: 'legacy-desktop-1',
      connectionId: 'conn-1',
      pairedDeviceId: 'device-1',
      pageCommandProtocolVersion: 1,
      pageInventoryProtocolVersion: 1,
      pageInventory: [],
      pageReconciliationProtocolVersion: 1,
      leaseReconnectProtocolVersion: 1,
      hostCapabilities: [BROWSER_HOST_WEBVIEW_CAPABILITY, BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY]
    })
    expect(runtime.getStatus().degradations).toBeUndefined()

    // Disconnecting into reconnecting grace removes the lease from active availability.
    first.disconnect()
    expect(runtime.getStatus().degradations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: BROWSER_UNAVAILABLE_ERROR_CODE, reason: 'unconfigured' })
      ])
    )

    // Reconnecting restores active availability without scanning.
    const restored = leases.attach({
      browserHostClientId: 'legacy-desktop-1',
      connectionId: 'conn-2',
      pairedDeviceId: 'device-1',
      pageCommandProtocolVersion: 1,
      pageInventoryProtocolVersion: 1,
      pageInventory: [],
      pageReconciliationProtocolVersion: 1,
      leaseReconnectProtocolVersion: 1,
      hostCapabilities: [BROWSER_HOST_WEBVIEW_CAPABILITY, BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY]
    })
    expect(runtime.getStatus().degradations).toBeUndefined()

    restored.release()
    expect(runtime.getStatus().degradations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: BROWSER_UNAVAILABLE_ERROR_CODE, reason: 'unconfigured' })
      ])
    )
  })

  it('keeps newest surviving volunteer priority when a newer duplicate subscription unregisters', async () => {
    const { runtime } = createRuntime()
    const requests = getBrowserHostRequestRegistry(runtime)
    const asked: string[] = []
    const stopA1 = requests.register({
      pairedDeviceId: 'device-a',
      emit: (event) => {
        asked.push('device-a')
        requests.settle({ pairedDeviceId: 'device-a' }, { requestId: event.requestId })
      }
    })
    const stopB1 = requests.register({
      pairedDeviceId: 'device-b',
      emit: (event) => {
        asked.push('device-b')
        requests.settle(
          { pairedDeviceId: 'device-b' },
          { requestId: event.requestId, browserHostClientId: 'host-b' }
        )
      }
    })
    const stopA2 = requests.register({
      pairedDeviceId: 'device-a',
      emit: () => {}
    })
    stopA2()

    await expect(requests.request()).resolves.toEqual({
      browserHostClientId: 'host-b',
      pairedDeviceId: 'device-b'
    })
    expect(asked).toEqual(['device-b'])

    stopA1()
    stopB1()
  })
})
