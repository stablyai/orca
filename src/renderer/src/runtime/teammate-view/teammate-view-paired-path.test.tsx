// @vitest-environment happy-dom

// The owner's window views a teammate's workspace as one more of their devices: the real store and
// the real paired paths, over a `window.api` that answers as main's view channel does (shapes from
// teammate-view-channel.test.ts, which lands each of these calls in their list).
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { personWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { toWebTerminalSurfaceTabId } from '../../../../shared/workspace-layout/terminal-surface-id'
import { SESSION_TABS_PERSON_LIST_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import { RUNTIME_PROTOCOL_VERSION } from '../../../../shared/remote-runtime/protocol/protocol-version'
import { setLocalRuntimeCapabilitiesForTests } from '../hosts/capabilities/local-runtime-capabilities'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { useWebSessionTabsSync } from '../web-session-tabs-sync/use-web-session-tabs-sync'
import { resetWebSessionTabsSyncTestState } from '../web-session-tabs-sync/testing/web-session-tabs-sync.test-fixture'
import { clearRuntimeCompatibilityCache } from '../rpc/compatibility/runtime-compatibility-cache'
import { useTeammateViewLifetime } from './teammate-view-lifetime'
import { endTeammateView, viewTeammateWorkspace } from './teammate-view-owner'
import { readFileSync } from 'node:fs'
import { selectKnownWorktreeById } from '@/store/workspaces/selection/known-worktree-selection'
import { getClientCreationActionPolicy } from '@/lib/workspace/creation/surface-policy/client-creation-action-policy'
import { runtimeTargetForWorkspaceOwner } from '@/lib/workspace/ownership/resolve-owner'
import { snapshotKillAllTerminalSurfaceIds } from '@/components/shared/kill-all-terminal-surfaces'
import { collectTerminalProviderSnapshotPtyIds } from '@/components/terminal/provider-snapshots/terminal-provider-snapshot-pty-inventory'
import { buildMobileSessionTabSnapshots } from '@/runtime/sync-runtime-graph/mobile-session-snapshots'
import { indexTerminalTabsByWorktree } from '@/runtime/sync-runtime-graph/graph-state'
import { agentSenderAliasParts } from '@/runtime/native-chat/agent-senders/agent-sender-alias-projection'
import { ownWorkspaceKeys } from '@/lib/workspace/ownership/own-workspace-entries'
import {
  buildWorkspaceSessionPayload,
  SESSION_RELEVANT_FIELDS
} from '@/lib/workspace/persistence/workspace-session'
import { buildWorkspaceSessionPatch } from '@/lib/workspace/persistence/workspace-session-patch'
import {
  buildWorkspaceSessionHostSnapshots,
  patchWorkspaceSessionByHost
} from '@/lib/workspace/persistence/workspace-session-host-persistence'
import { withTeammateViewGlobalsRouted } from '@/lib/workspace/persistence/workspace-session-view-routing'
import { teammateViewHostId } from '../../../../shared/workspace/identity/teammate-view-owner-name'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import {
  getAgentDetectionTargetKeyForWorktree,
  parseAgentDetectionTargetKey
} from '@/lib/agent-session/launch/inventory/useAgentDetectionTarget'
import { markHydratedBrowserPageHandles } from '@/store/slices/browser/hosts/browser-initialization-presentation-ownership'
import { resolve } from 'node:path'
import { getEditorFileReadContext } from '@/lib/editor/file-operations/editor-file-operation-owner'
import { getRuntimeGitDiff } from '@/runtime/source-control/git/runtime-git-diff-client'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { getReachableRuntimeSessionMirrorTargets } from '../web-session-tabs-sync/subscriptions/runtime-session-mirror-targets'
import {
  getReachableRuntimeEnvironmentIds,
  getRuntimeClientEventEnvironmentIds,
  pickRuntimeEnvironmentSyncState
} from '@/hooks/ipc-events/runtime-events/runtime-environment-subscription-selection'
import { loadRuntimeHostCatalogs } from '@/store/host-catalog/host-catalog-fence'
import { splitTerminalPaneWithInheritedCwd } from '@/components/terminal-pane/layout/split/terminal-pane-split-with-inherited-cwd'
import { reorderTabInGroup } from '@/runtime/workspace-layout/commands/tab-group-layout-owner-commands'
import { updateWebRuntimePaneLayout } from '@/runtime/hosted-terminals/actions/web-runtime-pane-layout-update'
import { useTabGroupTabCloseCommands } from '@/components/tab-group/workspace-model/useTabGroupTabCloseCommands'
import { subscribeRuntimeHostConnectionState } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { BROWSER_CLIENT_HOSTING_RUNTIME_CAPABILITIES } from '../../../../shared/browser/client-hosting/browser-client-hosting-eligibility'
import { BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY } from '../../../../shared/browser/runtime/browser-runtime-capabilities'
import { offerTeamSharing } from '../hosts/shared-bot-hosts/team-sharing-offered.test-fixture'

const layoutOwner = vi.hoisted(() => ({ isMain: false }))
vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  get ORCA_LAYOUT_OWNER_IS_MAIN() {
    return layoutOwner.isMain
  }
}))

const HOME = 'folder:home-1'
const K = personWorkspaceKey({ folderWorkspaceId: 'home-1', botId: 'agent-1', accountId: 'acct-p' })
const VIEW = `teammate-view:${K}`
const AGENT = {
  id: 'agent-1',
  hostId: LOCAL_EXECUTION_HOST_ID,
  folderWorkspaceId: 'home-1',
  shareViewer: undefined
} as const

// As main's view answers status.get: the host's own status, stamped as its device reads it.
const VIEW_STATUS = {
  runtimeId: 'runtime-host',
  rendererGraphEpoch: 1,
  graphStatus: 'ready',
  authoritativeWindowId: null,
  liveTabCount: 0,
  liveLeafCount: 0,
  protocolVersion: RUNTIME_PROTOCOL_VERSION,
  capabilities: [
    ...BROWSER_CLIENT_HOSTING_RUNTIME_CAPABILITIES,
    BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY
  ],
  deviceScope: 'runtime'
}

// A teammate's list as the view's stream sends it: keyed by K (main swaps the Home for it).
type HostTab = { id: string; parentTabId?: string }

function frame(tabs: HostTab[] = [terminalRow('mate-t1', 'term_mate-1')], version = 1) {
  return {
    worktree: K,
    publicationEpoch: 'renderer:epoch-1',
    snapshotVersion: version,
    activeGroupId: 'host-g-1',
    activeTabId: tabs.length > 0 ? 'mate-t1::leaf-1' : null,
    activeTabType: tabs.length > 0 ? 'terminal' : null,
    tabGroups:
      tabs.length > 0
        ? [{ id: 'host-g-1', activeTabId: 'mate-t1', tabOrder: tabs.map(hostTabId) }]
        : [],
    tabs
  }
}

function hostTabId(tab: HostTab): string {
  return tab.parentTabId ?? tab.id
}

function terminalRow(tabId: string, handle: string) {
  return {
    type: 'terminal',
    id: `${tabId}::leaf-1`,
    parentTabId: tabId,
    leafId: 'leaf-1',
    title: 'Mate Terminal',
    customTitle: null,
    ptyId: `${K}@@${tabId}`,
    parentLayout: {
      root: { type: 'leaf', leafId: 'leaf-1' },
      activeLeafId: 'leaf-1',
      expandedLeafId: null,
      ptyIdsByLeafId: { 'leaf-1': `${K}@@${tabId}` }
    },
    isActive: true,
    status: 'ready',
    terminal: handle
  }
}

const pageRow = {
  type: 'browser',
  id: 'mate-page-1',
  title: 'Preview',
  browserWorkspaceId: 'mate-page-1',
  browserPageId: 'mate-page-1',
  browserProfileId: 'default',
  placement: {
    kind: 'client',
    browserHostClientId: 'mate-laptop',
    browserHostGeneration: 1,
    pageHostGeneration: 1
  },
  url: 'https://example.com/',
  faviconUrl: null,
  loading: false,
  canGoBack: false,
  canGoForward: false,
  isActive: false,
  clientHost: { deviceName: 'Priya’s MacBook', offline: false }
}

type Sent = { selector: string; method: string; params?: unknown }
type Stream = { args: Sent; onResponse: (response: unknown) => void; onClose?: () => void }

function harness(extraAnswer?: (method: string, params: unknown) => unknown) {
  const sent: Sent[] = []
  const local: { method: string; params?: unknown }[] = []
  const streams: Stream[] = []
  const placements: unknown[] = []
  const answer = (method: string, params: unknown): unknown => {
    const custom = extraAnswer?.(method, params)
    if (custom !== undefined) {
      return custom
    }
    switch (method) {
      case 'status.get':
        return VIEW_STATUS
      case 'session.tabs.createTerminal':
        return {
          worktree: K,
          tab: { ...terminalRow('mate-new', 'term_mate-new'), isActive: true },
          publicationEpoch: 'renderer:epoch-1',
          snapshotVersion: 9
        }
      case 'terminal.inspectProcess':
        return {
          process: {
            foregroundProcess: null,
            hasChildProcesses: false,
            childProcessEvidence: 'no-children',
            idleShellProven: true
          }
        }
      default:
        return { params }
    }
  }
  const call = vi.fn(async (args: Sent) => {
    sent.push({ selector: args.selector, method: args.method, params: args.params })
    return {
      id: 'r',
      ok: true,
      result: answer(args.method, args.params),
      _meta: { runtimeId: 'runtime-host' }
    }
  })
  vi.stubGlobal('api', {
    ...window.api,
    runtime: {
      call: vi.fn(async (args: { method: string; params?: unknown }) => {
        local.push(args)
        return { id: 'l', ok: true, result: {} }
      }),
      subscribe: vi.fn(async () => ({ unsubscribe: vi.fn() }))
    },
    runtimeEnvironments: {
      call,
      getStatus: vi.fn(async () => ({ id: 's', ok: true, result: VIEW_STATUS })),
      subscribe: vi.fn(async (args: Sent, callbacks: Omit<Stream, 'args'>) => {
        streams.push({ args, ...callbacks })
        return { unsubscribe: vi.fn(), sendBinary: vi.fn() }
      }),
      prepareBrowserClientHostPlacement: vi.fn(async (args: unknown) => {
        placements.push(args)
        // Stubbed in renderer tests; main's handler is covered in teammate-view-channel.test.ts.
        throw new Error('Unknown environment')
      })
    }
  })
  const tabStream = (): Stream => {
    const found = streams.filter((stream) => stream.args.method === 'session.tabs.subscribe')
    expect(found).toHaveLength(1)
    return found[0]!
  }
  const draw = (body: ReturnType<typeof frame>, type = 'snapshot') =>
    act(() => tabStream().onResponse({ id: 's', ok: true, result: { type, ...body } }))
  return { sent, local, streams, placements, tabStream, draw }
}

function ownerOnHome(): void {
  useAppStore.setState(
    {
      ...useAppStore.getInitialState(),
      remoteBrowserPageHandlesByPageId: markHydratedBrowserPageHandles({})
    },
    true
  )
  useAppStore.setState({
    activeView: 'terminal',
    workspaceSessionReady: true,
    folderWorkspaces: [
      makeFolderWorkspace({
        id: 'home-1',
        name: 'Helper',
        folderPath: '/home/agent-1',
        executionHostId: LOCAL_EXECUTION_HOST_ID
      })
    ]
  })
  useAppStore.getState().setActiveWorktree(HOME, LOCAL_EXECUTION_HOST_ID)
  useAppStore.getState().createTab(HOME)
}

function homeSlices() {
  const state = useAppStore.getState()
  return JSON.stringify({
    tabs: state.tabsByWorktree[HOME],
    unified: state.unifiedTabsByWorktree[HOME],
    groups: state.groupsByWorktree[HOME],
    layout: state.layoutByWorktree[HOME],
    active: state.activeTabIdByWorktree[HOME],
    files: state.openFiles.filter((file) => file.worktreeId === HOME)
  })
}

const NAMES_VIEW = /person:|teammate-view:/

/** What this window writes, per partition: a full save, and a patch of every field. */
async function windowWrites(): Promise<{ sets: unknown; patches: unknown[] }> {
  const state = useAppStore.getState()
  const { snapshots } = buildWorkspaceSessionHostSnapshots(
    buildWorkspaceSessionPayload(state),
    state
  )
  const patch = vi.fn(async (_patch: unknown, _hostId?: string) => {})
  await patchWorkspaceSessionByHost(
    { get: vi.fn(), patch },
    buildWorkspaceSessionPatch(state, SESSION_RELEVANT_FIELDS),
    state
  ).written
  return { sets: structuredClone(snapshots), patches: structuredClone(patch.mock.calls) }
}

function mountWindow() {
  return renderHook(() => {
    useWebSessionTabsSync()
    useTeammateViewLifetime()
  })
}

beforeEach(() => {
  resetWebSessionTabsSyncTestState()
  clearRuntimeCompatibilityCache()
  setLocalRuntimeCapabilitiesForTests([SESSION_TABS_PERSON_LIST_RUNTIME_CAPABILITY])
  layoutOwner.isMain = false
})

let stopSharing = (): void => {}
// This account has sharing on, as main says it.
beforeEach(async () => {
  stopSharing = (await offerTeamSharing()).stop
})

afterEach(() => {
  stopSharing()
  setLocalRuntimeCapabilitiesForTests(null)
  vi.unstubAllGlobals()
})

/** Enters the view from the owner's Home with the paired sync mounted, and draws `drawn`. */
async function enterView(host: ReturnType<typeof harness>, drawn = frame()) {
  const window = mountWindow()
  act(() => viewTeammateWorkspace(AGENT, 'acct-p', 'people-row'))
  await vi.waitFor(() => host.tabStream())
  host.draw(drawn)
  await vi.waitFor(() =>
    expect(useAppStore.getState().unifiedTabsByWorktree[K] ?? []).toHaveLength(drawn.tabs.length)
  )
  return window
}

async function sends(
  host: ReturnType<typeof harness>,
  method: string,
  params: Record<string, unknown>
) {
  await vi.waitFor(() =>
    expect(host.sent).toContainEqual({
      selector: VIEW,
      method,
      params: expect.objectContaining({ worktree: `id:${K}`, ...params })
    })
  )
}

describe("a teammate's workspace, viewed as one more of their devices", () => {
  it('draws from the one paired stream on the view and sends each act there, never to the Home', async () => {
    const host = harness()
    ownerOnHome()
    const home = homeSlices()
    const window = await enterView(host, frame([terminalRow('mate-t1', 'term_mate-1'), pageRow]))
    expect(host.tabStream().args).toMatchObject({
      selector: VIEW,
      method: 'session.tabs.subscribe',
      params: { worktree: `id:${K}` }
    })
    const state = useAppStore.getState()
    // The area mounts it: its row is its Home's, on the view's host.
    expect(selectKnownWorktreeById(state, K)).toMatchObject({
      path: '/home/agent-1',
      hostId: teammateViewHostId(K)
    })
    // Its browser pages take the paired path from the start: its status was probed on entry.
    expect(getClientCreationActionPolicy(state, K)['managed-browser']).toEqual({
      state: 'enabled',
      provider: 'paired-runtime'
    })
    // Its owner is the view, whatever host a caller names for it.
    expect(runtimeTargetForWorkspaceOwner(state, { workspaceId: K, hostId: 'local' })).toEqual({
      kind: 'environment',
      environmentId: VIEW
    })
    const tabId = toWebTerminalSurfaceTabId('mate-t1')
    const groupId = state.groupsByWorktree[K]![0]!.id
    const ptyId = state.tabsByWorktree[K]![0]!.ptyId!

    // New terminal (Cmd+T and the tab bar's +).
    await act(() => useAppStore.getState().openNewTerminalTabInActiveWorkspace(groupId))
    await sends(host, 'session.tabs.createTerminal', {})
    // Split (Cmd+D), on their terminal's handle.
    splitTerminalPaneWithInheritedCwd({
      worktreeId: K,
      tabId,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the split reads only manager.splitPane
      manager: { splitPane: vi.fn() } as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the split reads only the transport's getPtyId
      paneTransports: new Map([[1, { getPtyId: () => ptyId } as never]]),
      paneCwdMap: new Map(),
      fallbackCwd: '/home/agent-1',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the split reads only the pane's id and leafId
      pane: { id: 1, leafId: 'leaf-1', terminal: {} } as never,
      direction: 'vertical',
      source: 'keyboard'
    })
    await vi.waitFor(() =>
      expect(host.sent).toContainEqual({
        selector: VIEW,
        method: 'terminal.split',
        params: expect.objectContaining({ terminal: 'term_mate-1', direction: 'vertical' })
      })
    )
    // Rename (the tab menu's Change Title).
    useAppStore.getState().setTabCustomTitle(tabId, 'Renamed by the owner')
    await sends(host, 'session.tabs.setTabProps', {
      tabId: 'mate-t1',
      customTitle: 'Renamed by the owner'
    })
    // Reorder with their page in the group: the page is in the order main checks.
    reorderTabInGroup(K, {
      kind: 'reorder',
      tabId: 'mate-page-1',
      groupId,
      tabOrder: useAppStore.getState().groupsByWorktree[K]![0]!.tabOrder.toReversed()
    })
    await sends(host, 'session.tabs.move', {
      kind: 'reorder',
      targetGroupId: 'host-g-1',
      tabOrder: ['mate-page-1', 'mate-t1']
    })
    // Pane layout change.
    await updateWebRuntimePaneLayout({
      worktreeId: K,
      tabId,
      root: { type: 'leaf', leafId: 'leaf-1' },
      expandedLeafId: null
    })
    await sends(host, 'session.tabs.updatePaneLayout', { tabId: 'mate-t1' })
    // Close (the tab menu's bulk close; a single close asks the same running-work guard first).
    const closing = renderHook(() => useTabGroupTabCloseCommands({ worktreeId: K }))
    closing.result.current.closeMany([tabId])
    await sends(host, 'session.tabs.close', { tabId: 'mate-t1', reason: 'user' })
    closing.unmount()
    // New browser tab: the paired placement request on the view, never a local page.
    await expect(
      act(() => useAppStore.getState().openNewBrowserTabInActiveWorkspace(groupId))
    ).rejects.toThrow()
    expect(host.placements).toEqual([expect.objectContaining({ selector: VIEW })])
    // Only their own page, mirrored as another device's: no page of the owner's opened here.
    expect(useAppStore.getState().browserTabsByWorktree[K]?.map(({ id }) => id)).toEqual([
      'mate-page-1'
    ])

    expect(host.sent.map(({ selector }) => selector).filter((id) => id !== VIEW)).toEqual([])
    expect(host.local).toEqual([])
    expect(homeSlices()).toBe(home)
    window.unmount()
  })

  it.each([false, true])(
    'opens a file and a diff as in a paired server’s workspace, with main owning the layout: %s',
    async (layoutOwnerIsMain) => {
      layoutOwner.isMain = layoutOwnerIsMain
      const host = harness()
      ownerOnHome()
      useAppStore.setState((state) => ({
        folderWorkspaces: [
          ...state.folderWorkspaces,
          makeFolderWorkspace({
            id: 'srv-1',
            name: 'Server',
            folderPath: '/home/agent-1',
            executionHostId: 'runtime:env-1'
          })
        ]
      }))
      const window = await enterView(host)
      // Each act on the view and on a paired server's workspace, as the window sends it.
      const actOn = async (worktreeId: string) => {
        host.sent.length = 0
        host.local.length = 0
        useAppStore.getState().openFile({
          filePath: '/home/agent-1/notes.md',
          relativePath: 'notes.md',
          worktreeId,
          language: 'markdown',
          mode: 'edit'
        })
        useAppStore
          .getState()
          .openDiff(worktreeId, '/home/agent-1/notes.md', 'notes.md', 'markdown', false)
        const diff = useAppStore
          .getState()
          .openFiles.find((file) => file.worktreeId === worktreeId && file.mode === 'diff')!
        // What the diff tab's loader reads it with.
        const context = getEditorFileReadContext(useAppStore.getState(), diff, '/home/agent-1')
        await getRuntimeGitDiff(
          { ...context, worktreeId, worktreePath: '/home/agent-1' },
          { filePath: 'notes.md', staged: false }
        )
        const tabs = (useAppStore.getState().unifiedTabsByWorktree[worktreeId] ?? [])
          .filter((tab) => tab.contentType !== 'terminal')
          .map((tab) => tab.contentType)
        const sent = host.sent
          .filter(({ method }) => method !== 'status.get')
          .map(({ method, params }) =>
            JSON.stringify({ method, params }).replaceAll(worktreeId, 'W')
          )
        return {
          tabs,
          sent,
          selectors: new Set(host.sent.map(({ selector }) => selector)),
          local: [...host.local]
        }
      }
      const server = await actOn('folder:srv-1')
      const view = await actOn(K)

      expect(view.tabs).toEqual(server.tabs)
      expect(view.sent).toEqual(server.sent)
      expect([...server.selectors]).toEqual(['env-1'])
      expect(view.sent).toContainEqual(expect.stringContaining('"method":"git.diff"'))
      expect([...view.selectors]).toEqual([VIEW])
      // Neither asked a host to open the file: files stay this window's tab, as for any paired server.
      expect(view.sent.join()).not.toContain('session.tabs.openFile')
      expect(view.local).toEqual([])
      expect(server.local).toEqual([])
      window.unmount()
    }
  )

  it('reads their workspace’s host as reached, as a device of theirs reaches it, with no status entry', async () => {
    const host = harness()
    ownerOnHome()
    const window = await enterView(host)
    // What a chat's outage card and send gate read: no reconnecting card over a chat in K.
    const states: string[] = []
    subscribeRuntimeHostConnectionState(VIEW, (state) => states.push(state))()
    expect(states).toEqual(['connected'])
    expect([...readRuntimeStatuses().keys()]).not.toContain(VIEW)
    window.unmount()
  })

  it('asks their workspace’s host which chat agents it runs, as for a paired server, and the owner’s own as before', async () => {
    const host = harness()
    ownerOnHome()
    const ownersBefore = getAgentDetectionTargetKeyForWorktree(useAppStore.getState(), HOME)
    const window = await enterView(host)
    const state = useAppStore.getState()
    // The + menu's agent probe and chat availability read this; unresolved shows "Couldn't check".
    expect(getResolvedExecutionHostIdForWorktree(state, K)).toBe(teammateViewHostId(K))
    expect(parseAgentDetectionTargetKey(getAgentDetectionTargetKeyForWorktree(state, K))).toEqual({
      kind: 'runtime',
      environmentId: VIEW,
      worktreeId: K
    })
    expect(getAgentDetectionTargetKeyForWorktree(state, HOME)).toBe(ownersBefore)
    window.unmount()
  })

  it('enters an empty workspace creating nothing, and leaves when the list is refused or ends', async () => {
    const host = harness()
    ownerOnHome()
    const ownTab = useAppStore.getState().activeTabId
    const window = await enterView(host, frame([]))
    // The view's stream answered an empty list; nothing seeded a first terminal into it.
    await act(async () => {})
    expect(host.sent.map(({ method }) => method)).toEqual(['status.get'])

    act(() =>
      host.tabStream().onResponse({
        id: 's',
        ok: false,
        error: { code: 'forbidden', message: 'unknown_tab_list_person' }
      })
    )
    expect(useAppStore.getState().activeWorktreeId).toBe(HOME)
    expect(useAppStore.getState().activeTabId).toBe(ownTab)

    host.streams.length = 0
    act(() => viewTeammateWorkspace(AGENT, 'acct-p', 'people-row'))
    await vi.waitFor(() => host.tabStream())
    // A share ending closes the view's streams.
    act(() => host.tabStream().onClose?.())
    expect(useAppStore.getState().activeWorktreeId).toBe(HOME)
    window.unmount()
  })

  it('keeps the view out of every host list, catalog sync and poll, and sends nothing its scope refuses', async () => {
    const host = harness()
    ownerOnHome()
    const window = await enterView(host)
    const state = useAppStore.getState()
    const statuses = readRuntimeStatuses()

    expect(state.runtimeEnvironments.map(({ id }) => id)).not.toContain(VIEW)
    expect([...statuses.keys()]).not.toContain(VIEW)
    expect(
      getReachableRuntimeSessionMirrorTargets({ ...state, runtimeStatusByEnvironmentId: statuses })
    ).toEqual([])
    const syncState = pickRuntimeEnvironmentSyncState(state, statuses)
    expect(getRuntimeClientEventEnvironmentIds(syncState)).toEqual([])
    expect(getReachableRuntimeEnvironmentIds(syncState)).toEqual([])
    const catalogTargets: string[] = []
    vi.stubGlobal('api', {
      ...globalThis.window.api,
      runtimeEnvironments: { ...globalThis.window.api.runtimeEnvironments, list: async () => [] }
    })
    await loadRuntimeHostCatalogs(useAppStore.getState, 'folder-workspaces', async (target) => {
      catalogTargets.push(target.environmentId)
    })
    expect(catalogTargets).toEqual([])
    // Only the one tab stream; no catalog, account or settings read rides the view.
    expect(host.streams.map(({ args }) => `${args.selector} ${args.method}`)).toEqual([
      `${VIEW} session.tabs.subscribe`
    ])
    const refused = new Set<string>(
      JSON.parse(
        readFileSync(
          resolve(process.cwd(), 'src/main/runtime/rpc/callers/teammate-method-classes.json'),
          'utf8'
        )
      ).refused
    )
    const asked = [...host.sent, ...host.streams.map(({ args }) => args)].map(
      ({ method }) => method
    )
    // Precondition: the refused list names what a view must never send.
    expect(refused.has('settings.get') && refused.has('ui.get')).toBe(true)
    expect(asked.filter((method) => refused.has(method))).toEqual([])
    window.unmount()
  })

  it('writes exactly what the owner alone would, while viewing, after acting and after leaving', async () => {
    const host = harness()
    ownerOnHome()
    const ownerTabId = useAppStore.getState().tabsByWorktree[HOME]![0]!.id
    useAppStore.getState().markWorktreeVisited(HOME, 1000, LOCAL_EXECUTION_HOST_ID)
    useAppStore.setState({
      editorDrafts: { '/home/agent-1/notes.md': 'OWNER UNSAVED EDITS' },
      sleepingAgentSessionsByPaneKey: {
        [`${ownerTabId}:leaf-0`]: {
          paneKey: `${ownerTabId}:leaf-0`,
          tabId: ownerTabId,
          worktreeId: HOME,
          agent: 'claude',
          providerSession: { key: 'session_id', id: 'owner-session' },
          prompt: 'ship it',
          state: 'working',
          capturedAt: 1,
          updatedAt: 1
        }
      }
    })
    const before = await windowWrites()
    // Not viewing, the routing hands the owner's save on as the same object.
    const ownPayload = buildWorkspaceSessionPayload(useAppStore.getState())
    expect(withTeammateViewGlobalsRouted(ownPayload, useAppStore.getState(), new Map())).toBe(
      ownPayload
    )
    const window = await enterView(host, frame([terminalRow('mate-t1', 'term_mate-1'), pageRow]))
    // Act in the view: a file of theirs with an unsaved draft, a running agent's record, a visit.
    useAppStore.getState().openFile({
      filePath: '/home/agent-1/notes.md',
      relativePath: 'notes.md',
      worktreeId: K,
      language: 'markdown',
      mode: 'edit'
    })
    const viewTabId = useAppStore.getState().tabsByWorktree[K]![0]!.id
    useAppStore.setState((state) => ({
      sleepingAgentSessionsByPaneKey: {
        ...state.sleepingAgentSessionsByPaneKey,
        [`${viewTabId}:leaf-1`]: {
          paneKey: `${viewTabId}:leaf-1`,
          tabId: viewTabId,
          worktreeId: K,
          agent: 'claude',
          providerSession: { key: 'session_id', id: 'mate-session' },
          prompt: 'fix it',
          state: 'working',
          capturedAt: 1,
          updatedAt: 1
        }
      }
    }))
    useAppStore.getState().markWorktreeVisited(K, 2000, teammateViewHostId(K))
    // Precondition: the store holds the view in the fields its saves are built from.
    expect(JSON.stringify(buildWorkspaceSessionPayload(useAppStore.getState()))).toMatch(NAMES_VIEW)
    const viewing = await windowWrites()
    expect(JSON.stringify(viewing)).not.toMatch(NAMES_VIEW)
    expect(viewing).toEqual(before)

    act(() => endTeammateView(HOME, 'back'))
    expect(useAppStore.getState().activeTabId).toBe(ownerTabId)
    expect(useAppStore.getState().editorDrafts['/home/agent-1/notes.md']).toBe(
      'OWNER UNSAVED EDITS'
    )
    expect(await windowWrites()).toEqual(before)
    window.unmount()
  })

  it('sends nothing on a view and leaves the owner’s save as it was when no view is opened', async () => {
    const host = harness()
    ownerOnHome()
    const before = await windowWrites()
    const window = mountWindow()
    const homeTab = useAppStore.getState().createTab(HOME)
    useAppStore.getState().setTabCustomTitle(homeTab.id, 'Mine')
    await act(async () => {})

    expect(host.sent).toEqual([])
    expect(host.streams).toEqual([])
    const after = await windowWrites()
    expect(JSON.stringify(after)).not.toMatch(NAMES_VIEW)
    // Only the owner's own act changed the save.
    expect(JSON.stringify(after)).toContain('Mine')
    expect(JSON.stringify(before)).not.toMatch(NAMES_VIEW)
    window.unmount()
  })

  it('restores the owner’s workspace and tab on Back, also after switching teammate A to B', async () => {
    const host = harness()
    ownerOnHome()
    const ownerTabId = useAppStore.getState().activeTabId
    const viewB = personWorkspaceKey({
      folderWorkspaceId: 'home-1',
      botId: 'agent-1',
      accountId: 'acct-q'
    })
    const window = await enterView(host)
    expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(teammateViewHostId(K))

    act(() => viewTeammateWorkspace(AGENT, 'acct-q', 'people-row'))
    expect(useAppStore.getState().activeWorktreeId).toBe(viewB)
    expect(useAppStore.getState().teammateViewReturnTarget?.worktreeId).toBe(HOME)
    act(() => endTeammateView(viewB, 'back'))
    expect(useAppStore.getState().activeWorktreeId).toBe(HOME)
    expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(LOCAL_EXECUTION_HOST_ID)
    expect(useAppStore.getState().activeTabId).toBe(ownerTabId)
    expect(useAppStore.getState().teammateViewReturnTarget).toBeNull()
    window.unmount()
  })

  it('loads an old save that left a teammate’s workspace active, or person keys in it, into the owner’s own', async () => {
    ownerOnHome()
    const ownTab = {
      id: 'owner-tab-1',
      ptyId: null,
      worktreeId: HOME,
      title: 'Owner',
      customTitle: null,
      color: null,
      sortOrder: 0,
      createdAt: 1
    }
    // Hydrate an old save whose active key was a person key directly through the renderer's loader.
    useAppStore.getState().hydrateWorkspaceSession({
      activeRepoId: null,
      activeWorktreeId: K,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an older build's save, whose active key was a person key.
      activeWorkspaceKey: K as never,
      activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
      activeTabId: 'teammate-tab-1',
      tabsByWorktree: {
        [HOME]: [ownTab],
        [K]: [{ ...ownTab, id: 'teammate-tab-1', worktreeId: K, title: 'Theirs' }]
      },
      activeTabIdByWorktree: { [HOME]: 'owner-tab-1', [K]: 'teammate-tab-1' },
      lastVisitedAtByWorktreeId: { [K]: 5 },
      terminalLayoutsByTabId: {}
    })
    expect(useAppStore.getState().activeWorktreeId).toBe(HOME)
    expect(useAppStore.getState().activeWorkspaceKey).toBe(HOME)
    expect(useAppStore.getState().activeTabId).toBe('owner-tab-1')
    // What it left under the person key never reaches a save again.
    expect(JSON.stringify(await windowWrites())).not.toMatch(NAMES_VIEW)

    // A save from before any view existed loads as it always did.
    useAppStore.getState().hydrateWorkspaceSession({
      activeRepoId: null,
      activeWorktreeId: HOME,
      activeTabId: 'owner-tab-1',
      tabsByWorktree: { [HOME]: [ownTab] },
      terminalLayoutsByTabId: {}
    })
    expect(useAppStore.getState().activeWorktreeId).toBe(HOME)
    expect(useAppStore.getState().activeTabId).toBe('owner-tab-1')
  })

  it('records no visit or navigation history for the view', async () => {
    const host = harness()
    ownerOnHome()
    useAppStore.getState().markWorktreeVisited(HOME, 1000, LOCAL_EXECUTION_HOST_ID)
    useAppStore.getState().recordWorktreeVisit(HOME)
    const recency = { ...useAppStore.getState().lastVisitedAtByWorktreeId }
    const history = [...useAppStore.getState().worktreeNavHistory]
    const window = await enterView(host)

    useAppStore.getState().markWorktreeVisited(K, 2000, teammateViewHostId(K))
    useAppStore.getState().seedActiveWorktreeLastVisitedIfMissing()
    useAppStore.getState().recordWorktreeVisit(K)

    expect(useAppStore.getState().lastVisitedAtByWorktreeId).toEqual(recency)
    expect(useAppStore.getState().worktreeNavHistory).toEqual(history)
    window.unmount()
  })

  it("keeps the view out of every walk over this window's own workspaces", async () => {
    const host = harness()
    ownerOnHome()
    const window = await enterView(host)
    const state = useAppStore.getState()
    const viewTabIds = new Set((state.tabsByWorktree[K] ?? []).map((tab) => tab.id))
    const viewPtyId = state.tabsByWorktree[K]![0]!.ptyId!

    expect(snapshotKillAllTerminalSurfaceIds(state).filter((id) => viewTabIds.has(id))).toEqual([])
    expect(collectTerminalProviderSnapshotPtyIds(state)).not.toContain(viewPtyId)
    expect(
      buildMobileSessionTabSnapshots(state, false).map((snapshot) => snapshot.worktree)
    ).not.toContain(K)
    expect(indexTerminalTabsByWorktree(state.tabsByWorktree).has(K)).toBe(false)
    // Precondition: the view has terminal and tab buckets a walk could reach.
    expect(Object.keys(state.tabsByWorktree)).toContain(K)
    expect(Object.keys(state.unifiedTabsByWorktree)).toContain(K)
    expect(agentSenderAliasParts(state)).toHaveLength(
      ownWorkspaceKeys(state.unifiedTabsByWorktree).length +
        ownWorkspaceKeys(state.tabsByWorktree).length
    )
    window.unmount()
  })
})
