// @vitest-environment happy-dom

// The owner's window views a teammate's workspace as one more of their devices: the real store and
// the real paired paths, over a `window.api` that answers as main's view channel does (shapes from
// teammate-view-channel.test.ts, which lands each of these calls in their list).
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { personWorkspaceKey } from '#shared/workspace/identity/person-workspace-key'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { SESSION_TABS_PERSON_LIST_RUNTIME_CAPABILITY } from '#shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import { RUNTIME_PROTOCOL_VERSION } from '#shared/remote-runtime/protocol/protocol-version'
import { setLocalRuntimeCapabilitiesForTests } from '../hosts/capabilities/local-runtime-capabilities'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { useWebSessionTabsSync } from '../web-session-tabs-sync/use-web-session-tabs-sync'
import { resetWebSessionTabsSyncTestState } from '../web-session-tabs-sync/testing/web-session-tabs-sync.test-fixture'
import { clearRuntimeCompatibilityCache } from '../rpc/compatibility/runtime-compatibility-cache'
import { reorderTabInGroup } from '@/runtime/workspace-layout/commands/tab-group-layout-owner-commands'
import { moveTabToNewPaneColumn } from '@/components/tab-bar/pane-actions/tab-move-to-pane-column'
import { sessionTabsStreamFailure } from '@/runtime/web-session-tabs-sync/subscriptions/session-tabs-stream-events'
import { useTeammateViewLifetime } from './teammate-view-lifetime'
import { endTeammateView, viewTeammateWorkspace } from './teammate-view-owner'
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
import {
  teammateViewHostId,
  teammateViewOwner
} from '#shared/workspace/identity/teammate-view-owner-name'
import { markHydratedBrowserPageHandles } from '@/store/slices/browser/hosts/browser-initialization-presentation-ownership'
import { BROWSER_CLIENT_HOSTING_RUNTIME_CAPABILITIES } from '#shared/browser/client-hosting/browser-client-hosting-eligibility'
import { BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY } from '#shared/browser/runtime/browser-runtime-capabilities'
import { offerTeamSharing } from '../hosts/shared-bot-hosts/team-sharing-offered.test-fixture'

const HOME = 'folder:home-1'
const K = personWorkspaceKey({ folderWorkspaceId: 'home-1', botId: 'agent-1', accountId: 'acct-p' })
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
  vi.useRealTimers()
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

describe("a teammate's workspace, viewed as one more of their devices", () => {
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

  it('draws the order a tab is moved to there, until their host refuses it', async () => {
    let refuses = false
    const host = harness((method) => {
      if (method === 'session.tabs.move' && refuses) {
        throw new Error('invalid_tab_order')
      }
      return undefined
    })
    ownerOnHome()
    const window = await enterView(
      host,
      frame([terminalRow('mate-t1', 'term_mate-1'), terminalRow('mate-t2', 'term_mate-2')])
    )
    const group = (key: string) => useAppStore.getState().groupsByWorktree[key]![0]!
    // The owner's own group by the same id, as a teammate viewing the owner can hold one.
    useAppStore.setState(({ groupsByWorktree }) => ({
      groupsByWorktree: { ...groupsByWorktree, [HOME]: [{ ...group(HOME), id: group(K).id }] }
    }))
    const own = group(HOME).tabOrder
    const [first, second] = group(K).tabOrder
    const move = (tabId: string, tabOrder: string[]) =>
      act(() => {
        reorderTabInGroup(K, { kind: 'reorder', tabId, groupId: group(K).id, tabOrder })
      })
    const moves = () => host.sent.filter(({ method }) => method === 'session.tabs.move')

    move(second!, [second!, first!])
    expect(group(K).tabOrder).toEqual([second, first])
    await vi.waitFor(() => expect(moves()).toHaveLength(1))
    expect(moves()[0]!.params).toMatchObject({ tabOrder: ['mate-t2', 'mate-t1'] })

    refuses = true
    move(first!, [first!, second!])
    expect(group(K).tabOrder).toEqual([first, second])
    await vi.waitFor(() => expect(group(K).tabOrder).toEqual([second, first]))
    expect(moves()).toHaveLength(2)

    // Two drags before either answer: back to the order their host holds, not to the first drag's.
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    move(first!, [first!, second!])
    move(second!, [second!, first!])
    await vi.waitFor(() => expect(warned).toHaveBeenCalledTimes(2))
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
    expect(group(K).tabOrder).toEqual([second, first])
    warned.mockRestore()

    act(() => {
      moveTabToNewPaneColumn({
        unifiedTabId: first!,
        groupId: group(K).id,
        worktreeId: K,
        direction: 'right'
      })
    })
    expect(useAppStore.getState().groupsByWorktree[K]!.map(({ tabOrder }) => tabOrder)).toEqual([
      [second],
      [first]
    ])
    expect(group(HOME).tabOrder).toEqual(own)
    window.unmount()
  })

  it.each([
    ['the owner’s window', { code: 'runtime_error', message: 'unknown_tab_list_person' }],
    ['a socket', { code: 'forbidden', message: 'unknown_tab_list_person' }],
    ['a socket whose device was removed', { code: 'unauthorized', message: 'Invalid device' }]
  ])(
    'stays through a dropped stream and a failed retry, and leaves once %s is refused',
    async (_on, refused) => {
      const host = harness()
      ownerOnHome()
      const window = await enterView(host)
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const resubscribed = async (count: number): Promise<Stream> => {
        await act(() => vi.advanceTimersByTimeAsync(5_000))
        const lists = host.streams.filter(
          (stream) => stream.args.method === 'session.tabs.subscribe'
        )
        expect(lists).toHaveLength(count)
        return lists[count - 1]!
      }

      const failure = () => sessionTabsStreamFailure(teammateViewOwner(K), K)

      act(() => host.tabStream().onClose?.())
      expect(useAppStore.getState().activeWorktreeId).toBe(K)
      const retry = await resubscribed(2)
      act(() =>
        retry.onResponse({
          id: 's',
          ok: false,
          error: { code: 'runtime_error', message: 'runtime_unavailable' }
        })
      )
      expect(useAppStore.getState().activeWorktreeId).toBe(K)
      expect(failure()).toBe('failed')
      const last = await resubscribed(3)
      expect(failure()).toBe('retrying')
      act(() => last.onResponse({ id: 's', ok: false, error: refused }))
      expect(useAppStore.getState().activeWorktreeId).toBe(HOME)
      window.unmount()
    }
  )
})
