// Shared-workspace, multi-desktop, and isolated-profile agent browser tab placement on orcad and headless Electron.
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BROWSER_SCREENCAST_LOCAL_STREAM_RUNTIME_CAPABILITY,
  BROWSER_SCREENCAST_RUNTIME_CAPABILITY
} from '../../../../shared/browser/runtime/browser-runtime-capabilities'
import { BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY } from '../../../../shared/browser/client-hosting/browser-client-automation-protocol'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { BROWSER_HOST_WEBVIEW_CAPABILITY } from '../../../runtime/browser-host/leases/browser-host-capability-selection'
import { getBrowserHostLeaseRegistry } from '../../../runtime/browser-host/leases/browser-host-lease-registry-instance'
import { getBrowserHostRequestRegistry } from '../../../runtime/browser-host/leases/browser-host-request-registry'
import { setRuntimeBrowserCommandsFactory } from '../../../runtime/browser/installation/runtime-browser-commands-factory'
import { RuntimeBrowserTabCreation } from '../../../runtime/browser/tabs/browser-tab-creation'
import { runInRemoteCliBrowserScope } from '../../../runtime/desktop-browser-bridge/remote-cli-browser-scope'
import { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { orcadClientPageCommand } from '../orcad-client-page-commands'
import { ElectronServeBrowserProcess } from './electron-serve-browser-process'
import { inMemoryLayoutSession } from './in-memory-layout-session.test-fixture'

const WORKSPACE = {
  id: folderWorkspaceKey('shared-ws'),
  path: '/tmp/shared-ws',
  isMain: true,
  isFolder: true
}

afterEach(() => {
  vi.restoreAllMocks()
  setRuntimeBrowserCommandsFactory(null)
})

function makeWorkspaceRuntime(store: unknown = null): OrcaRuntimeService {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests pass minimal store doubles for bot-share checks.
  const runtime = new OrcaRuntimeService(store as never)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests only need resolved workspace identity.
  vi.spyOn(runtime, 'resolveBrowserWorkspace').mockResolvedValue(WORKSPACE as never)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests only need resolved workspace identity.
  vi.spyOn(runtime, 'resolveWorkspaceSelector').mockResolvedValue(WORKSPACE as never)
  vi.spyOn(runtime, 'resolveBrowserNetworkExecutionHostForWorktree').mockResolvedValue({
    kind: 'native',
    runtimeId: runtime.getRuntimeId(),
    revision: 1
  })
  return runtime
}

describe('orcad shared-workspace and isolated-profile agent browser tab placement', () => {
  it('gates streaming on browser.screencast.local-stream.v1 so older sidecars keep hidden-engine refusal', async () => {
    const bot = {
      id: 'bot-1',
      folderWorkspaceId: undefined,
      shares: [{ kind: 'account', status: 'active' }]
    }
    const processHandle = new ElectronServeBrowserProcess('/bin/echo', '/tmp/fake-orcad')
    const sidecarCalls: { method: string; params: Record<string, unknown> }[] = []
    let nextSidecarId = 0
    processHandle['metadata'] = {
      runtimeId: 'sidecar-rt',
      pid: process.pid,
      transports: [],
      authToken: 'secret',
      startedAt: 1_700_000_000_000
    }
    // Older sidecar advertises browser.screencast.v1 (WS) but NOT browser.screencast.local-stream.v1.
    processHandle['sidecarCapabilities'] = [
      'browser.headless.v1',
      BROWSER_SCREENCAST_RUNTIME_CAPABILITY
    ]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test replaces private sidecar RPC transport hook without spawning Electron.
    const processInternals = processHandle as unknown as {
      request: (meta: unknown, method: string, params: unknown) => Promise<unknown>
    }
    processInternals.request = async (_meta, method, params) => {
      const record =
        typeof params === 'object' && params !== null && !Array.isArray(params)
          ? Object.fromEntries(Object.entries(params))
          : {}
      sidecarCalls.push({ method, params: record })
      if (method === 'browser.tabCreate') {
        return { browserPageId: `sidecar-${++nextSidecarId}` }
      }
      if (method === 'browser.tabClose') {
        return { closed: true }
      }
      return {}
    }

    const engineAvailable = () => processHandle.isAvailable()
    const engineCanStream = () =>
      processHandle.sidecarWith(BROWSER_SCREENCAST_LOCAL_STREAM_RUNTIME_CAPABILITY) !== null
    setRuntimeBrowserCommandsFactory(
      (host) => {
        const commands = processHandle.createCommands(host)
        return new Proxy(Object.create(null), {
          get: (_t, property) => {
            if (property === 'then' || typeof property !== 'string') {
              return undefined
            }
            const forward = (args: unknown[], name: string = property) => {
              // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dynamic Proxy dispatch forwards method names from RuntimeBrowserCommands.
              const table = commands as unknown as Record<string, (...a: unknown[]) => unknown>
              return table[name]!(...args)
            }
            return (
              orcadClientPageCommand(host, property, forward, engineAvailable, engineCanStream) ??
              ((...args: unknown[]) => forward(args))
            )
          }
        })
      },
      {
        supportsEngineCapability: (cap) => processHandle.sidecarWith(cap) !== null,
        listEngineSessionTabs: (worktreeId) => processHandle.sessionTabsForWorktree(worktreeId),
        headless: true,
        clientHostingWithoutEngine: true,
        limitsClientPagesToDefaultProfile: true,
        isAvailable: engineAvailable
      }
    )

    // Older sidecar: orcad does NOT advertise screencast and still refuses --profile without --headless.
    // A worker workspace stamped to the shared bot, not its Home: resolved by one owner lookup.
    let sharedWorkspace = true
    const layout = inMemoryLayoutSession()
    const runtime = makeWorkspaceRuntime({
      getBots: () => [bot],
      getRepos: () => [],
      getRepo: () => undefined,
      getWorkspaceSession: layout.read,
      setWorkspaceSession: layout.write,
      applyLayoutCommand: layout.apply,
      getFolderWorkspace: (id: string) =>
        id === 'shared-ws' && sharedWorkspace
          ? {
              id,
              isArchived: false,
              botOwner: { installationId: 'install-1', botId: bot.id, how: 'created' }
            }
          : undefined
    })
    expect(runtime.getStatus().capabilities).not.toContain(BROWSER_SCREENCAST_RUNTIME_CAPABILITY)
    await expect(
      runtime.browserTabCreate({
        url: 'http://localhost:3000/admin',
        worktree: WORKSPACE.id,
        profileId: 'isolated-team'
      })
    ).rejects.toThrow(/rerun.*--headless/i)

    // Upgrade sidecar capability to include local-stream: now orcad advertises screencast and opens tabs on sidecar.
    processHandle['sidecarCapabilities'] = [
      'browser.headless.v1',
      BROWSER_SCREENCAST_RUNTIME_CAPABILITY,
      BROWSER_SCREENCAST_LOCAL_STREAM_RUNTIME_CAPABILITY
    ]
    expect(runtime.getStatus().capabilities).toContain(BROWSER_SCREENCAST_RUNTIME_CAPABILITY)

    // Attach 1 owner desktop volunteer AND 1 online teammate lease.
    const requests = getBrowserHostRequestRegistry(runtime)
    const askedRequestIds: string[] = []
    const unregisterVolunteer = requests.register({
      pairedDeviceId: 'owner-device-1',
      emit: (event) => {
        askedRequestIds.push(event.requestId)
        requests.settle({ pairedDeviceId: 'owner-device-1' }, { requestId: event.requestId })
      }
    })
    const leases = getBrowserHostLeaseRegistry(runtime)
    leases.attach({
      browserHostClientId: 'teammate-desktop-1',
      pairedDeviceId: 'teammate-device-1',
      connectionId: 'conn-teammate',
      hostCapabilities: [
        BROWSER_HOST_WEBVIEW_CAPABILITY,
        BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY
      ],
      teammate: true
    })

    // Shared workspace routes directly to the streamable server browser without asking the owner desktop.

    const createdShared = await runtime.browserTabCreate({
      url: 'http://localhost:3000/dashboard',
      worktree: WORKSPACE.id
    })
    const sharedPageId = createdShared.browserPageId
    expect(askedRequestIds).toEqual([])
    // Main's layout lists the streamed tab, as frame-drawn desktops need.
    expect(layout.savedBrowserPageIds(WORKSPACE.id)).toEqual([sharedPageId])
    expect(processHandle.sessionTabsForWorktree(WORKSPACE.id)).toEqual([
      expect.objectContaining({
        browserPageId: sharedPageId,
        url: 'http://localhost:3000/dashboard',
        isActive: true
      })
    ])
    // Clients get the row too: projection keeps it as a live page, not a stale one.
    const listed = await runtime.listMobileSessionTabs(`id:${WORKSPACE.id}`)
    expect(listed.tabs).toEqual([expect.objectContaining({ browserPageId: sharedPageId })])

    const profileRequest = {
      url: 'http://localhost:3000/admin',
      worktree: WORKSPACE.id,
      profileId: 'isolated-team'
    }
    await expect(runtime.browserTabCreate(profileRequest)).rejects.toThrow('--headless')
    const createdProfile = await runtime.browserTabCreate({
      ...profileRequest,
      placement: { kind: 'server' }
    })
    expect(layout.savedBrowserPageIds(WORKSPACE.id)).toEqual([
      sharedPageId,
      createdProfile.browserPageId
    ])
    expect(sidecarCalls.at(-1)).toMatchObject({
      method: 'browser.tabCreate',
      params: {
        url: 'http://localhost:3000/admin',
        profileId: 'isolated-team',
        placement: { kind: 'server' }
      }
    })

    // Worktree-less agent create still refuses with the --worktree hint, even with --profile.
    await expect(
      runtime.browserTabCreate({ url: 'http://localhost:3000/orphan', profileId: 'isolated-team' })
    ).rejects.toThrow(/--worktree/i)

    // Private workspace with 1 owner desktop volunteer still asks the owner's desktop even when a teammate is online.
    sharedWorkspace = false
    const fellBack = await runtime.browserTabCreate({
      url: 'http://localhost:3000/private',
      worktree: WORKSPACE.id
    })
    expect(askedRequestIds).toHaveLength(1)
    expect(fellBack.browserPageId).toBe('sidecar-3')
    unregisterVolunteer()

    // An owner without a paired device can recover a streamed profile, but never as a hidden tab.
    sharedWorkspace = true
    const selector = `id:${WORKSPACE.id}`
    const closed = await runtime.closeMobileSessionTab(selector, createdProfile.browserPageId, {
      person: 'owner',
      reason: 'user'
    })
    expect(closed.retirementConfirmed).toBe(true)
    await runtime.serveBrowserTabs.closesSettled()
    expect(layout.savedBrowserPageIds(WORKSPACE.id)).not.toContain(createdProfile.browserPageId)
    const streaming = processHandle['sidecarCapabilities']
    processHandle['sidecarCapabilities'] = ['browser.headless.v1']
    await expect(runtime.reopenClosedSessionTab(selector)).rejects.toThrow('--headless')
    processHandle['sidecarCapabilities'] = streaming
    const reopened = await runtime.reopenClosedSessionTab(selector)
    const recovered = processHandle
      .sessionTabsForWorktree(WORKSPACE.id)
      .find((tab) => tab.browserProfileId === 'isolated-team')
    expect(recovered?.url).toBe('http://localhost:3000/admin')
    expect(recovered?.browserPageId).not.toBe(createdProfile.browserPageId)
    expect(layout.savedBrowserPageIds(WORKSPACE.id)).toContain(recovered?.browserPageId)
    expect(reopened).toEqual({ reopened: true, tabId: recovered?.browserPageId })
    await expect(runtime.reopenClosedSessionTab(selector)).resolves.toEqual({ reopened: false })
  })
})

describe('headless Electron offscreen shared-audience placement', () => {
  it('opens agent tabs on the offscreen server browser when two owner desktops are connected', async () => {
    const offscreenCreated: { url: string; profileId?: string }[] = []
    const runtime = makeWorkspaceRuntime()
    const leases = getBrowserHostLeaseRegistry(runtime)
    leases.attach({
      browserHostClientId: 'owner-desktop-1',
      pairedDeviceId: 'owner-device-1',
      connectionId: 'conn-1',
      hostCapabilities: [BROWSER_HOST_WEBVIEW_CAPABILITY, BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY]
    })
    leases.attach({
      browserHostClientId: 'owner-desktop-2',
      pairedDeviceId: 'owner-device-2',
      connectionId: 'conn-2',
      hostCapabilities: [BROWSER_HOST_WEBVIEW_CAPABILITY, BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY]
    })
    const requests = getBrowserHostRequestRegistry(runtime)
    const unregisterVolunteer = requests.register({
      pairedDeviceId: 'owner-device-1',
      emit: () => {}
    })

    const lookup = Promise.withResolvers<typeof WORKSPACE>()
    const creation = new RuntimeBrowserTabCreation(
      {
        resolveBrowserWorkspace: () => lookup.promise,
        getBrowserHostLeaseRegistry: () => leases,
        getBrowserHostRequestRegistry: () => requests,
        isSharedBrowserWorkspace: async () => false,
        getAgentBrowserBridge: () => null,
        getAvailableAuthoritativeWindowId: () => null,
        getOffscreenBrowserBackend: () => ({
          createTab: async (params) => {
            offscreenCreated.push({ url: params.url ?? '', profileId: params.profileId })
            return { browserPageId: 'offscreen-shared-1' }
          },
          closeTab: async () => {},
          ownsTab: () => true,
          clearState: () => {},
          setTabProfile: async () => {}
        }),
        notifyHeadlessBrowserSessionTabsChanged: () => {},
        notifyBrowserPageList: () => {},
        markHeadlessBrowserSessionTabActive: async () => {},
        getPairedDeviceName: () => null,
        getRuntimeBrowserPageRegistry: () => {
          throw new Error('should not place client page')
        },
        getAuthoritativeWindowId: () => HEADLESS_RUNTIME_WINDOW_ID,
        resolveBrowserNetworkExecutionHost: async () => ({
          kind: 'native',
          runtimeId: runtime.getRuntimeId(),
          revision: 1
        })
      },
      {
        requireAgentBrowserBridge: () => {
          throw new Error('bridge not needed')
        },
        notifyRendererNavigation: () => {}
      }
    )

    const attachment = new AbortController()
    const pending = runInRemoteCliBrowserScope(
      WORKSPACE.id,
      () => creation.browserTabCreate({ worktree: WORKSPACE.id, placement: { kind: 'server' } }),
      attachment.signal
    )
    attachment.abort()
    lookup.resolve(WORKSPACE)
    await expect(pending).rejects.toMatchObject({ code: 'desktop_browser_bridge_unavailable' })
    expect(offscreenCreated).toEqual([])

    const result = await creation.browserTabCreate({
      url: 'http://localhost:3000/shared',
      worktree: WORKSPACE.id
    })
    expect(result.browserPageId).toBe('offscreen-shared-1')
    expect(offscreenCreated).toEqual([
      { url: 'http://localhost:3000/shared', profileId: undefined }
    ])
    unregisterVolunteer()
  })
})
