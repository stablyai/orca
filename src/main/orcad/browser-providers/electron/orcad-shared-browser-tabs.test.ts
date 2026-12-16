// Shared-workspace, multi-desktop, and isolated-profile agent browser tab placement on orcad and headless Electron.
import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  BROWSER_SCREENCAST_LOCAL_STREAM_RUNTIME_CAPABILITY,
  BROWSER_SCREENCAST_RUNTIME_CAPABILITY
} from '../../../../shared/browser/runtime/browser-runtime-capabilities'
import { BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY } from '../../../../shared/browser/client-hosting/browser-client-automation-protocol'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { applyLayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-commands'
import { loadWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import { saveWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-save'
import type { LayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { BROWSER_HOST_WEBVIEW_CAPABILITY } from '../../../runtime/browser-host/leases/browser-host-capability-selection'
import { getBrowserHostLeaseRegistry } from '../../../runtime/browser-host/leases/browser-host-lease-registry-instance'
import { getBrowserHostRequestRegistry } from '../../../runtime/browser-host/leases/browser-host-request-registry'
import type { RuntimeBrowserCommandHost } from '../../../runtime/browser/commands/browser-command-contracts'
import { ServeBrowserTabs } from '../../../runtime/browser/headless/serve-browser-tabs'
import { setRuntimeBrowserCommandsFactory } from '../../../runtime/browser/installation/runtime-browser-commands-factory'
import { RuntimeBrowserTabCreation } from '../../../runtime/browser/tabs/browser-tab-creation'
import { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { ExternalChromiumTabRegistry } from '../chromium/external-chromium-tab-registry'
import { orcadClientPageCommand } from '../orcad-client-page-commands'
import { ElectronServeBrowserProcess } from './electron-serve-browser-process'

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
    const runtime = makeWorkspaceRuntime({
      getBots: () => [bot],
      getRepos: () => [],
      getRepo: () => undefined,
      getWorkspaceSession: () => ({ tabsByWorktree: {} }),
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
    expect(createdShared.browserPageId).toBe('sidecar-1')
    expect(askedRequestIds).toEqual([])
    expect(processHandle.sessionTabsForWorktree(WORKSPACE.id)).toEqual([
      expect.objectContaining({
        browserPageId: 'sidecar-1',
        url: 'http://localhost:3000/dashboard',
        isActive: true
      })
    ])
    // Clients get the row too: projection keeps it as a live page, not a stale one.
    const listed = await runtime.listMobileSessionTabs(`id:${WORKSPACE.id}`)
    expect(listed.tabs).toEqual([expect.objectContaining({ browserPageId: 'sidecar-1' })])

    const createdProfile = await runtime.browserTabCreate({
      url: 'http://localhost:3000/admin',
      worktree: WORKSPACE.id,
      profileId: 'isolated-team'
    })
    expect(createdProfile.browserPageId).toBe('sidecar-2')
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

    const creation = new RuntimeBrowserTabCreation(
      {
        resolveBrowserWorkspace: async () => WORKSPACE,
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

describe('orcad engine groupSplit layout ownership', () => {
  it('carries groupSplit through ServeBrowserTabs on both Electron sidecar and ExternalChromium engines', async () => {
    let session: WorkspaceSessionState = {
      activeRepoId: null,
      activeWorktreeId: null,
      activeTabId: null,
      tabsByWorktree: {},
      terminalLayoutsByTabId: {}
    }
    const serveBrowserTabs = new ServeBrowserTabs({
      backend: () => null,
      windowless: () => true,
      livePageIds: () => new Set(),
      savedWorktreeIds: () => [WORKSPACE.id],
      session: () => session,
      hostId: () => LOCAL_EXECUTION_HOST_ID,
      save: (_worktreeId, next) => {
        session = next
      },
      applyLayout: async (command: LayoutCommand) => {
        const loaded = loadWorkspaceLayout(LOCAL_EXECUTION_HOST_ID, session, nameBasedLoadContext())
        const outcome = applyLayoutCommand(loaded.layout, command, {
          mintId: randomUUID,
          mintLeafId: randomUUID,
          now: Date.now
        })
        if (!outcome.ok) {
          return outcome
        }
        session = saveWorkspaceLayout({ ...loaded, layout: outcome.model })
        return { ok: true as const, result: outcome.result }
      }
    })
    await serveBrowserTabs.openThenStart(
      { worktreeId: WORKSPACE.id, pageId: 'base-page', url: 'https://base.test/', title: '' },
      async () => ({ browserPageId: 'base-page' })
    )
    const baseGroupId = session.tabGroups?.[WORKSPACE.id]?.[0]?.id
    expect(baseGroupId).toEqual(expect.any(String))

    const host = {
      resolveBrowserWorkspace: async () => WORKSPACE,
      getAgentBrowserBridge: () => null,
      getRuntimeBrowserPageRegistry: () => ({ yieldSelection: () => {}, getPage: () => undefined }),
      notifyHeadlessBrowserSessionTabsChanged: () => {},
      notifyBrowserPageList: () => {},
      markHeadlessBrowserSessionTabActive: async () => {},
      retireRuntimeOwnedBrowserSessionTab: (wt: string, pageId: string) =>
        serveBrowserTabs.closed(wt, pageId),
      serveBrowserTabs
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test provides every host hook used by browserTabCreate/browserTabClose.
    } as unknown as RuntimeBrowserCommandHost

    const sidecar = new ElectronServeBrowserProcess('/bin/echo', '/tmp/fake-orcad')
    sidecar['metadata'] = {
      runtimeId: 'sidecar-rt',
      pid: process.pid,
      transports: [],
      authToken: 'secret',
      startedAt: 1_700_000_000_000
    }
    sidecar['sidecarCapabilities'] = [BROWSER_SCREENCAST_LOCAL_STREAM_RUNTIME_CAPABILITY]
    let failSidecarCreate = false
    const sidecarCalls: { method: string; params: Record<string, unknown> }[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test injects sidecar RPC transport without spawning Electron.
    ;(
      sidecar as unknown as {
        request: (meta: unknown, method: string, params: unknown) => Promise<unknown>
      }
    ).request = async (_meta, method, params) => {
      sidecarCalls.push({
        method,
        params:
          typeof params === 'object' && params !== null && !Array.isArray(params)
            ? Object.fromEntries(Object.entries(params))
            : {}
      })
      if (method === 'browser.tabCreate') {
        if (failSidecarCreate) {
          throw new Error('sidecar boom')
        }
        return { browserPageId: 'sidecar-internal-1' }
      }
      return { closed: true }
    }

    const sidecarCommands = sidecar.createCommands(host)
    const sidecarCreated = await sidecarCommands.browserTabCreate({
      worktree: WORKSPACE.id,
      url: 'https://sidecar.test/',
      page: 'sidecar-split-page',
      targetGroupId: 'sidecar-split-group',
      groupSplit: { besideGroupId: baseGroupId!, direction: 'right' }
    })
    expect(sidecarCreated).toEqual({ browserPageId: 'sidecar-split-page' })
    expect(sidecarCalls).toEqual([
      {
        method: 'browser.tabCreate',
        params: {
          url: 'https://sidecar.test/',
          worktree: undefined,
          clipboardViewerId: undefined,
          placement: { kind: 'server' }
        }
      }
    ])
    expect(session.tabGroups?.[WORKSPACE.id]?.map((g) => g.id)).toEqual([
      baseGroupId,
      'sidecar-split-group'
    ])
    expect(
      session.tabGroups?.[WORKSPACE.id]?.find((g) => g.id === 'sidecar-split-group')?.tabOrder
    ).toEqual(['sidecar-split-page'])

    // Refuses missing besideGroupId before calling the sidecar.
    await expect(
      sidecarCommands.browserTabCreate({
        worktree: WORKSPACE.id,
        url: 'https://missing.test/',
        page: 'sidecar-missing-page',
        targetGroupId: 'sidecar-missing-group',
        groupSplit: { besideGroupId: 'no-such-group', direction: 'right' }
      })
    ).rejects.toMatchObject({ code: 'invalid_argument' })
    expect(sidecarCalls).toHaveLength(1)

    // Collapses the split group when the sidecar fails to start the page.
    failSidecarCreate = true
    await expect(
      sidecarCommands.browserTabCreate({
        worktree: WORKSPACE.id,
        url: 'https://fail.test/',
        page: 'sidecar-fail-page',
        targetGroupId: 'sidecar-fail-group',
        groupSplit: { besideGroupId: baseGroupId!, direction: 'right' }
      })
    ).rejects.toThrow('sidecar boom')
    await serveBrowserTabs.closesSettled()
    expect(session.tabGroups?.[WORKSPACE.id]?.map((g) => g.id)).toEqual([
      baseGroupId,
      'sidecar-split-group'
    ])

    await sidecarCommands.browserTabClose({ worktree: WORKSPACE.id, page: 'sidecar-split-page' })
    await serveBrowserTabs.closesSettled()
    expect(session.tabGroups?.[WORKSPACE.id]?.map((g) => g.id)).toEqual([baseGroupId])

    // ExternalChromiumTabRegistry honors groupSplit, rolls back on failure, refuses missing target, and retires on close.
    let failChromiumCreate = false
    const chromiumRuns: string[][] = []
    const chromiumSession = {
      selectPage: async () => ({ switched: false }),
      run: async (args: string[]) => {
        chromiumRuns.push(args)
        if (args[0] === 'tab' && args[1] === 'new') {
          if (failChromiumCreate) {
            throw new Error('chromium boom')
          }
          return { tabId: 'agent-tab-1' }
        }
        return {}
      },
      readTabs: async () => []
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test injects minimal ExternalChromiumBrowserSession double.
    const chromiumTabs = new ExternalChromiumTabRegistry(chromiumSession as never)

    const chromiumCreated = await chromiumTabs.createTab(host, {
      worktree: WORKSPACE.id,
      url: 'https://chromium.test/',
      page: 'chromium-split-page',
      targetGroupId: 'chromium-split-group',
      groupSplit: { besideGroupId: baseGroupId!, direction: 'right' }
    })
    expect(chromiumCreated).toEqual({ browserPageId: 'chromium-split-page' })
    expect(session.tabGroups?.[WORKSPACE.id]?.map((g) => g.id)).toEqual([
      baseGroupId,
      'chromium-split-group'
    ])
    expect(
      session.tabGroups?.[WORKSPACE.id]?.find((g) => g.id === 'chromium-split-group')?.tabOrder
    ).toEqual(['chromium-split-page'])

    const runsBeforeRefusal = chromiumRuns.length
    await expect(
      chromiumTabs.createTab(host, {
        worktree: WORKSPACE.id,
        url: 'https://missing.test/',
        page: 'chromium-missing-page',
        targetGroupId: 'chromium-missing-group',
        groupSplit: { besideGroupId: 'no-such-group', direction: 'right' }
      })
    ).rejects.toMatchObject({ code: 'invalid_argument' })
    expect(chromiumRuns).toHaveLength(runsBeforeRefusal)

    failChromiumCreate = true
    await expect(
      chromiumTabs.createTab(host, {
        worktree: WORKSPACE.id,
        url: 'https://fail.test/',
        page: 'chromium-fail-page',
        targetGroupId: 'chromium-fail-group',
        groupSplit: { besideGroupId: baseGroupId!, direction: 'right' }
      })
    ).rejects.toThrow('chromium boom')
    await serveBrowserTabs.closesSettled()
    expect(session.tabGroups?.[WORKSPACE.id]?.map((g) => g.id)).toEqual([
      baseGroupId,
      'chromium-split-group'
    ])

    await chromiumTabs.closeTab(host, { worktree: WORKSPACE.id, page: 'chromium-split-page' })
    await serveBrowserTabs.closesSettled()
    expect(session.tabGroups?.[WORKSPACE.id]?.map((g) => g.id)).toEqual([baseGroupId])
  })
})
