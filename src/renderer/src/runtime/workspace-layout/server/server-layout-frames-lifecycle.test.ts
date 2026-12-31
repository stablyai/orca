import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  annotateBrowserPageHandles,
  commitBrowserPageHandleOwnership,
  readBrowserPageHandlesEnvRevision
} from '@/store/slices/browser/hosts/browser-initialization-presentation-ownership'
import { ownedEditorFileId } from '../../../../../shared/workspace-session/workspace-session-pane-ownership'

import type {
  PublishedTab,
  PublishedWorkspaceLayout
} from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import {
  pureClientDraftTabKey,
  type PureClientDesktopOverlayPatch
} from '../../../../../shared/workspace-session/pure-client-desktop-overlay'
import {
  setFrameDrawnServerWorkspaces,
  setPureClientPartitionFrozen,
  setPureClientServerEnvironment
} from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { flushPureClientDesktopOverlays } from './pure-client-overlay-flush'
import { resetMirroredTerminalTabsForTests } from '../../web-session-tabs-sync/terminal-handles/mirrored-terminal-tab-index'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { LAYOUT_EMPTY_GROUPS_CAPABILITY } from '#shared/workspace-layout/published-layout/layout-intents-capability'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import {
  latestSessionTabsSnapshotByWorktree,
  replayableSessionTabsSnapshotByWorktree,
  sessionTabsFreshnessKey,
  VISIBILITY_INVENTORY_REMOVAL_EPOCH
} from '../../web-session-tabs-sync/state'
import { whileFrameDrawnCloseIsUnanswered } from '../../web-session-tabs-sync/closing/frame-drawn-user-close'
import {
  holdWebSessionCloseForReplay,
  MAX_WEB_SESSION_CLOSE_REPLAY_ATTEMPTS,
  pairedTerminalTabCloseIntentStoreOf,
  settleWebSessionCloseReplay,
  takeDueWebSessionCloseReplays
} from '../../web-session-tabs-sync/closing/web-session-close-replay'
import { redrawServerLayoutWorkspace, serverLayoutApplyRoute } from './server-layout-apply-routes'
import { serverShowsNoTabs } from './awaited-server-frames'
import { mainLayoutFrameSender } from '../testing/main-loaded-layout-frames.test-fixture'
import {
  CAPABLE,
  createFakeLayoutStreams,
  createServerHarness,
  ENV,
  LEAF_ID,
  mirrorSnapshot,
  NOW,
  senderSnapshot,
  serverLayout,
  serverTerminalTab,
  sessionTabs,
  settle,
  surface,
  WT
} from './testing/server-layout-frames.test-fixture'

type LifecycleMocks = {
  streams: ReturnType<typeof createFakeLayoutStreams> | null
  owners: Map<string, string>
  rpcCalls: { method: string; params: unknown }[]
  resyncCalls: { environmentId: string; worktreeId: string }[]
  refresh: ReturnType<typeof vi.fn<(...args: unknown[]) => unknown>>
}

const mocks = vi.hoisted((): LifecycleMocks => ({
  streams: null,
  owners: new Map(),
  rpcCalls: [],
  resyncCalls: [],
  refresh: vi.fn()
}))

vi.mock('../../web-session-tabs-sync/inventory/web-runtime-session-snapshot', () => ({
  refreshWebRuntimeSessionTabsSnapshot: (...args: unknown[]) => mocks.refresh(...args)
}))

vi.mock('../frames/runtime-layout-client', () => ({
  subscribeRuntimeLayout: (
    ...args: Parameters<ReturnType<typeof createFakeLayoutStreams>['subscribe']>
  ) => mocks.streams!.subscribe(...args)
}))

vi.mock('../../web-session-tabs-sync/workspace-selection/mirrored-workspace-owner', () => ({
  mirroredRuntimeEnvironmentIdForWorkspace: (_state: unknown, key: string | null | undefined) =>
    key ? (mocks.owners.get(key) ?? null) : null
}))

vi.mock('../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspaces', () => ({
  resyncMirroredServerWorkspace: async (environmentId: string, worktreeId: string) => {
    mocks.resyncCalls.push({ environmentId, worktreeId })
  }
}))

vi.mock('../../rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (_target: unknown, method: string, params: unknown) => {
    mocks.rpcCalls.push({ method, params })
    return { ok: true }
  }
}))

const WSL = 'wsl:ubuntu'

describe('paired server layout frames lifecycle', () => {
  const harness = createServerHarness(mocks)

  beforeEach(() => {
    vi.stubGlobal('window', { api: {} })
    mocks.streams = createFakeLayoutStreams()
    mocks.owners.clear()
    mocks.rpcCalls.length = 0
    mocks.resyncCalls.length = 0
    mocks.refresh.mockReset()
    latestSessionTabsSnapshotByWorktree.clear()
    replayableSessionTabsSnapshotByWorktree.clear()
    setFrameDrawnServerWorkspaces(ENV, new Set())
    setPureClientServerEnvironment(ENV, null)
    resetMirroredTerminalTabsForTests()
  })

  afterEach(() => {
    harness.uninstallAll()
    for (const environmentId of [ENV, WSL]) {
      setFrameDrawnServerWorkspaces(environmentId, new Set())
      setPureClientServerEnvironment(environmentId, null)
      setPureClientPartitionFrozen(environmentId, false)
    }
    resetMirroredTerminalTabsForTests()
    vi.unstubAllGlobals()
  })

  it("tells main at once when a frame takes a file's tab away, and not when it only names a tab", async () => {
    const patches: PureClientDesktopOverlayPatch[] = []
    vi.stubGlobal('window', {
      api: {
        session: {
          setPureClientFrozen: async () => setPureClientPartitionFrozen(ENV, true),
          savePureClientDesktopOverlay: async (
            _id: string,
            patch: PureClientDesktopOverlayPatch
          ) => {
            patches.push(patch)
            return true
          }
        }
      }
    })
    const store = harness.mirroredStore()
    harness.setServers(store, [{ ...CAPABLE, remoteClient: true }])
    harness.install(store)
    const stream = mocks.streams!.openTo(ENV)
    const sender = mainLayoutFrameSender()
    const terminalTab = serverTerminalTab('host-tab-1', LEAF_ID, 'server-pty-1')
    const file = {
      filePath: '/srv/a.txt',
      relativePath: 'a.txt',
      worktreeId: WT,
      language: 'plaintext'
    }
    const fileTab: PublishedTab = {
      id: 'host-file-1',
      kind: 'editor',
      entityId: file.filePath,
      executionHostId: 'local',
      createdAt: NOW,
      customTitle: null,
      color: null
    }
    const withFile = { ...serverLayout([terminalTab, fileTab]), editorFiles: [file] }
    const arriving = {
      ...withFile,
      editorDrafts: {
        [ownedEditorFileId(file.filePath, '', ENV)]: {
          dirtyDraftContent: 'arrived',
          strandedDrafts: [{ ...file, dirtyDraftContent: 'stored beside it' }]
        }
      }
    }
    mocks.streams!.send(stream, senderSnapshot(sender, { [WT]: arriving }, 1))
    await settle()
    const [opened] = store.getState().openFiles
    expect(store.getState().editorDrafts[opened!.id]).toBe('arrived')
    expect(Object.values(store.getState().strandedEditorDrafts).flat()).toMatchObject([
      { dirtyDraftContent: 'stored beside it' }
    ])
    // Main has no text for the file any more: what arrived stays.
    mocks.streams!.send(stream, senderSnapshot(sender, { [WT]: withFile }, 2))
    await settle()
    expect(store.getState().editorDrafts[opened!.id]).toBe('arrived')
    await vi.waitFor(() => expect(patches.some((patch) => patch.draftsSet)).toBe(true))
    patches.length = 0

    store.getState().setEditorDraft(opened!.id, 'typed on')
    const renamed = serverLayout([{ ...terminalTab, customTitle: 'Renamed' }, fileTab])
    mocks.streams!.send(
      stream,
      senderSnapshot(sender, { [WT]: { ...renamed, editorFiles: [file] } }, 3)
    )
    await settle()
    expect(patches.filter((patch) => patch.draftsSet)).toEqual([])

    mocks.streams!.send(stream, senderSnapshot(sender, { [WT]: serverLayout([terminalTab]) }, 4))
    await settle()
    expect(store.getState().openFiles).toEqual([])
    const removal = patches.find((patch) => patch.draftsRemove)
    expect(removal?.draftsRemove).toEqual([pureClientDraftTabKey(WT, file.filePath)])
    expect(removal).not.toHaveProperty('draftsEnded')
    // The one still to be recovered here must not replace the text that left.
    expect(Object.values(removal?.draftsSet ?? {})).toMatchObject([
      { dirtyDraftContent: 'stored beside it', startedHere: true }
    ])
  })

  it('keeps a tab closed on a stopped host away from redraws until the host takes or refuses it', async () => {
    const store = harness.mirroredStore(WSL)
    harness.setServers(store, [{ ...CAPABLE, environmentId: WSL, remoteClient: true }])
    harness.install(store)
    const stream = mocks.streams!.openTo(WSL)
    const layout = serverLayout(
      ['host-tab-1', 'host-tab-2'].map((id) => serverTerminalTab(id, LEAF_ID, `pty-${id}`))
    )
    mocks.streams!.send(stream, senderSnapshot(mainLayoutFrameSender(), { [WT]: layout }, 1))
    await settle()
    const tabs = (): string[] | undefined => store.getState().groupsByWorktree[WT]?.[0]?.tabOrder
    const [first, second] = ['web-terminal-host-tab-1', 'web-terminal-host-tab-2']
    expect(tabs()).toEqual([first, second])

    store.setState({
      wslHostStatuses: {
        [WSL]: { environmentId: WSL, distro: 'Ubuntu', state: 'idle', detail: null }
      }
    })
    // The tab shown next asks to start its terminal; that refusal draws the workspace again.
    const answer = Promise.withResolvers<void>()
    store.getState().closeTab(first, { reason: 'user', remoteCloseOwnedByHost: true })
    const sent = whileFrameDrawnCloseIsUnanswered(
      WSL,
      { worktreeId: WT, tabId: 'host-tab-1', reason: 'user' },
      () => answer.promise
    )
    redrawServerLayoutWorkspace(WSL, WT)
    await settle()
    expect(tabs()).toEqual([second])

    const closes = pairedTerminalTabCloseIntentStoreOf(store.getState)
    holdWebSessionCloseForReplay(closes, { environmentId: WSL }, WT, ['host-tab-1'])
    answer.resolve()
    await sent
    redrawServerLayoutWorkspace(WSL, WT)
    await settle()
    expect(tabs()).toEqual([second])

    for (let attempt = 0; attempt < MAX_WEB_SESSION_CLOSE_REPLAY_ATTEMPTS; attempt++) {
      const due = takeDueWebSessionCloseReplays(closes, WSL, WT, new Set(['host-tab-1']))
      settleWebSessionCloseReplay(closes, due[0]!, false)
    }
    await settle()
    expect(tabs()).toEqual([first, second])
  })

  it('drops a browser tab closed on a running host with the frame that comes before the answer', async () => {
    const store = harness.mirroredStore(WSL)
    harness.setServers(store, [{ ...CAPABLE, environmentId: WSL, remoteClient: true }])
    harness.install(store)
    const stream = mocks.streams!.openTo(WSL)
    const sender = mainLayoutFrameSender()
    const terminal = serverTerminalTab('host-tab-1', LEAF_ID, 'pty-1')
    const page: PublishedTab = {
      id: 'web-1',
      kind: 'browser',
      entityId: 'web-1',
      executionHostId: 'local',
      createdAt: NOW,
      customTitle: null,
      color: null
    }
    const tabs = (): string[] | undefined => store.getState().groupsByWorktree[WT]?.[0]?.tabOrder
    mocks.streams!.send(stream, senderSnapshot(sender, { [WT]: serverLayout([terminal, page]) }, 1))
    await settle()
    expect(tabs()).toHaveLength(2)

    const answer = Promise.withResolvers<void>()
    const close = { worktreeId: WT, tabId: tabs()![1]!, reason: 'user' }
    const sent = whileFrameDrawnCloseIsUnanswered(WSL, close, () => answer.promise)
    mocks.streams!.send(stream, senderSnapshot(sender, { [WT]: serverLayout([terminal]) }, 2))
    await settle()
    expect(tabs()).toEqual(['web-terminal-host-tab-1'])
    answer.resolve()
    await sent
  })

  it('lets the host end a tab that is still drawn while its close is kept', async () => {
    const store = harness.mirroredStore(WSL)
    harness.setServers(store, [{ ...CAPABLE, environmentId: WSL, remoteClient: true }])
    harness.install(store)
    const stream = mocks.streams!.openTo(WSL)
    const sender = mainLayoutFrameSender()
    const [closed, open] = ['host-tab-1', 'host-tab-2'].map((id) =>
      serverTerminalTab(id, LEAF_ID, `pty-${id}`)
    )
    const both = serverLayout([closed!, open!])
    mocks.streams!.send(stream, senderSnapshot(sender, { [WT]: both }, 1))
    await settle()
    const closes = pairedTerminalTabCloseIntentStoreOf(store.getState)
    holdWebSessionCloseForReplay(closes, { environmentId: WSL }, WT, ['host-tab-1'])
    mocks.streams!.send(stream, senderSnapshot(sender, { [WT]: serverLayout([open!]) }, 2))
    await settle()
    expect(store.getState().groupsByWorktree[WT]?.[0]?.tabOrder).toEqual([
      'web-terminal-host-tab-2'
    ])
  })

  it.each<[string, Record<string, PublishedWorkspaceLayout>, boolean]>([
    ['no layout of the workspace', {}, true],
    [
      'a layout without tabs or groups',
      { [WT]: { ...serverLayout([]), groups: [], groupLayout: undefined } },
      true
    ],
    [
      'a layout with a tab',
      { [WT]: serverLayout([serverTerminalTab('host-tab-1', LEAF_ID, 'server-pty-1')]) },
      false
    ]
  ])('knows from the first frame whether a workspace has tabs: %s', async (_, layouts, noTabs) => {
    const store = harness.mirroredStore()
    harness.setServers(store, [{ ...CAPABLE, remoteClient: true }])
    harness.install(store)
    const stream = mocks.streams!.openTo(ENV)
    expect(serverShowsNoTabs(ENV, WT)).toBe(false)
    mocks.streams!.send(stream, senderSnapshot(mainLayoutFrameSender(), layouts, 1))
    await settle()
    expect(serverShowsNoTabs(ENV, WT)).toBe(noTabs)
  })

  it("keeps a selected empty workspace's root group when its server connects after the click", async () => {
    const store = harness.mirroredStore()
    const hostId = toRuntimeExecutionHostId(ENV)
    store.setState({
      groupsByWorktree: {},
      layoutByWorktree: {},
      activeGroupIdByWorktree: {},
      worktreesByRepo: {
        repo: [makeWorktree({ id: WT, repoId: 'repo', path: '/worktree', hostId })]
      }
    })
    harness.setServers(store, [{ ...CAPABLE, remoteClient: true }])
    store
      .getState()
      .runtimeStatusByEnvironmentId.get(ENV)!
      .status!.capabilities!.push(LAYOUT_EMPTY_GROUPS_CAPABILITY)
    const root = store.getState().ensureWorktreeRootGroup(WT)
    // On the first connect the mirror's answer can come before any layout frame.
    mirrorSnapshot(store, ENV, { ...sessionTabs([], 2), activeGroupId: null, activeTabType: null })
    expect(store.getState().groupsByWorktree[WT]?.map((group) => group.id)).toEqual([root])
    harness.install(store)
    const stream = mocks.streams!.openTo(ENV)
    const sender = mainLayoutFrameSender()
    const empty = { ...serverLayout([]), groups: [], groupLayout: undefined }
    const filled = serverLayout([serverTerminalTab('host-tab-1', LEAF_ID, 'server-pty-1')])
    const shownGroups = async (layout: PublishedWorkspaceLayout, seq: number) => {
      mocks.streams!.send(stream, senderSnapshot(sender, { [WT]: layout }, seq))
      await settle()
      return store.getState().groupsByWorktree[WT]?.map((group) => group.id)
    }
    expect(await shownGroups(empty, 1)).toEqual([root])
    expect(serverLayoutApplyRoute(ENV, WT)?.holdsEmptyGroups).toBe(true)
    expect(runtimeEnvironmentIdUnlessTwin(store.getState(), WT)).toBe(ENV)
    expect(store.getState().layoutByWorktree[WT]).toEqual({ type: 'leaf', groupId: root })
    // A tab opened by another client brings the server's group, without the window's beside it.
    expect(await shownGroups(filled, 2)).toEqual(['host-group-1'])
    expect(await shownGroups(empty, 3)).toBeUndefined()

    // A workspace removed on the host loses its root.
    setFrameDrawnServerWorkspaces(ENV, new Set())
    store.getState().ensureWorktreeRootGroup(WT)
    mirrorSnapshot(store, ENV, {
      ...sessionTabs([], 4),
      publicationEpoch: VISIBILITY_INVENTORY_REMOVAL_EPOCH
    })
    expect(store.getState().groupsByWorktree[WT]).toBeUndefined()
  })

  it('shows the text of a tab that comes back to a strip where the file was opened again clean', async () => {
    const patches: PureClientDesktopOverlayPatch[] = []
    vi.stubGlobal('window', {
      api: {
        session: {
          setPureClientFrozen: async () => setPureClientPartitionFrozen(ENV, true),
          savePureClientDesktopOverlay: async (
            _id: string,
            patch: PureClientDesktopOverlayPatch
          ) => {
            patches.push(patch)
            return true
          }
        }
      }
    })
    const store = harness.mirroredStore()
    harness.setServers(store, [{ ...CAPABLE, remoteClient: true }])
    harness.install(store)
    const stream = mocks.streams!.openTo(ENV)
    const sender = mainLayoutFrameSender()
    const file = {
      filePath: '/srv/a.txt',
      relativePath: 'a.txt',
      worktreeId: WT,
      language: 'plaintext'
    }
    const fileTab = (id: string, entityId: string, createdAt: number): PublishedTab => ({
      id,
      kind: 'editor',
      entityId,
      executionHostId: 'local',
      createdAt,
      customTitle: null,
      color: null
    })
    const terminalTab = serverTerminalTab('host-tab-1', LEAF_ID, 'server-pty-1')
    // The server names the file by path for the moved tab and by owned id for the new one, so its strip
    // takes both and this window draws them as one.
    const clean = fileTab('opened-again', ownedEditorFileId(file.filePath, WT, undefined), NOW + 1)
    const returning = fileTab('moved-tab', file.filePath, NOW)
    const layoutOf = (...tabs: PublishedTab[]) => ({
      ...serverLayout([terminalTab, ...tabs]),
      editorFiles: tabs.length > 0 ? [file] : []
    })
    const withText = (dirtyDraftContent: string) => ({
      ...layoutOf(clean, returning),
      editorDrafts: {
        [ownedEditorFileId(file.filePath, '', ENV)]: {
          dirtyDraftContent,
          strandedDrafts: [{ ...file, dirtyDraftContent: 'stored beside it' }]
        }
      }
    })
    const layouts = [layoutOf(), layoutOf(clean), withText('typed there')]
    for (const [index, layout] of layouts.entries()) {
      mocks.streams!.send(stream, senderSnapshot(sender, { [WT]: layout }, index + 1))
      await settle()
    }
    const [shown] = store.getState().openFiles
    expect(store.getState().openFiles).toHaveLength(1)
    expect(shown?.isDirty).toBe(true)
    expect(store.getState().editorDrafts[shown!.id]).toBe('typed there')
    // The text stored beside it comes along, and main learns at once that this window has both.
    const stranded = Object.values(store.getState().strandedEditorDrafts).flat()
    expect(stranded.map((draft) => draft.dirtyDraftContent)).toEqual(['stored beside it'])
    expect(patches.flatMap((patch) => Object.values(patch.draftsSet ?? {}))).toMatchObject([
      {
        dirtyDraftContent: 'typed there',
        strandedDrafts: [{ dirtyDraftContent: 'stored beside it' }]
      }
    ])
    store.getState().settleRecoveredStrandedEditorDrafts(new Set(stranded))

    // Main may repeat the stored text after this window changed or discarded it.
    store.getState().setEditorDraft(shown!.id, 'typed on')
    mocks.streams!.send(stream, senderSnapshot(sender, { [WT]: withText('typed there') }, 4))
    await settle()
    expect(store.getState().editorDrafts[shown!.id]).toBe('typed on')
    expect(store.getState().strandedEditorDrafts).toEqual({})
    store.getState().clearEditorDraft(shown!.id)
    store.getState().markFileDirty(shown!.id, false)
    mocks.streams!.send(stream, senderSnapshot(sender, { [WT]: withText('typed there') }, 5))
    await settle()
    expect(store.getState().editorDrafts[shown!.id]).toBeUndefined()

    mocks.streams!.send(stream, senderSnapshot(sender, { [WT]: layoutOf(clean) }, 6))
    await settle()
    store.getState().setEditorDraft(shown!.id, 'typed here')
    store.getState().markFileDirty(shown!.id, true)
    mocks.streams!.send(stream, senderSnapshot(sender, { [WT]: withText('typed there') }, 7))
    await settle()
    expect(store.getState().editorDrafts[shown!.id]).toBe('typed here')
  })
  it('shows a stored text in a second window whose mirror drew the file before the first frame', async () => {
    vi.stubGlobal('window', { api: { ownership: { windowKey: 'pop-out' } } })
    const store = harness.mirroredStore()
    const tabId = 'host-file-1'
    const file = {
      filePath: '/srv/a.txt',
      relativePath: 'a.txt',
      worktreeId: WT,
      language: 'plaintext'
    }
    const terminal = surface('host-tab-1', LEAF_ID, 'terminal-1')
    const mirrored = sessionTabs([terminal], 2)
    mirrorSnapshot(store, ENV, {
      ...mirrored,
      tabs: [
        ...mirrored.tabs,
        {
          type: 'file',
          id: tabId,
          title: 'a.txt',
          filePath: file.filePath,
          relativePath: file.relativePath,
          language: file.language,
          isDirty: false,
          isActive: false
        }
      ]
    })
    expect(store.getState().openFiles).toMatchObject([{ isDirty: false }])
    harness.setServers(store, [{ ...CAPABLE, remoteClient: true }])
    harness.install(store)
    const terminalTab = serverTerminalTab('host-tab-1', LEAF_ID, 'server-pty-1')
    const fileTab: PublishedTab = {
      id: tabId,
      kind: 'editor',
      entityId: file.filePath,
      executionHostId: 'local',
      createdAt: NOW,
      customTitle: null,
      color: null
    }
    const layout = {
      ...serverLayout([terminalTab, fileTab]),
      editorFiles: [file],
      editorDrafts: { [ownedEditorFileId(file.filePath, '', ENV)]: { dirtyDraftContent: 'stored' } }
    }
    mocks.streams!.send(
      mocks.streams!.openTo(ENV),
      senderSnapshot(mainLayoutFrameSender(), { [WT]: layout }, 1)
    )
    await settle()
    const [shown] = store.getState().openFiles
    expect(shown?.isDirty).toBe(true)
    expect(store.getState().editorDrafts[shown!.id]).toBe('stored')
  })

  it('replays session.tabs once, gates failed retries, and ignores stale rejections', async () => {
    const store = harness.mirroredStore()
    void (harness.setServers(store, [{ ...CAPABLE, remoteClient: true }]), harness.install(store))
    const [st, sender] = [mocks.streams!.openTo(ENV), mainLayoutFrameSender()]
    const tab = { ...serverTerminalTab('b', LEAF_ID, 'p'), kind: 'browser' as const }
    const bt0 = { id: 'b', createdAt: NOW, pageIds: ['page-1'] }
    const bt = { ...bt0, clientHost: { browserHostClientId: 'desktop-own', savedAt: NOW } }
    const layout: PublishedWorkspaceLayout = { ...serverLayout([tab]), browserTabs: [bt] }
    const layouts: Record<string, PublishedWorkspaceLayout> = { [WT]: layout }
    let [seq, reads] = [0, 0]
    const s = (l: typeof layouts) => senderSnapshot(sender, l, ++seq)
    const calls = () => mocks.refresh.mock.calls.length
    const send = (...fs: ReturnType<typeof senderSnapshot>[]) =>
      fs.reduce((p, f) => p.then(() => (mocks.streams!.send(st, f), settle())), Promise.resolve())
    const run = (...fs: ReturnType<typeof senderSnapshot>[]) => send(...fs).then(calls)
    expect(await run(s(layouts))).toBe(0)
    mocks.refresh.mockRejectedValueOnce(new Error('t'))
    const key = sessionTabsFreshnessKey(ENV, WT)
    const snap = { publicationEpoch: 'e', snapshotVersion: 4 }
    latestSessionTabsSnapshotByWorktree.set(key, snap)
    const redraw = () => (redrawServerLayoutWorkspace(ENV, WT), settle())
    expect((await redraw(), replayableSessionTabsSnapshotByWorktree.get(key))).toEqual(snap)
    const rec = (l: PublishedWorkspaceLayout) => sender.records(WT, l, ++seq)
    const draft = (d: string) => ({ ...layout, editorDrafts: { f: { dirtyDraftContent: d } } })
    expect(await run(rec(draft('a')), rec(draft('b')))).toBe(1)
    const call = [ENV, WT, { background: true, errorMode: 'throw' }]
    expect((await send(s(layouts), s(layouts)), mocks.refresh.mock.calls)).toEqual([call, call])
    const pend = async (...fs: ReturnType<typeof senderSnapshot>[]) => {
      const p = Promise.withResolvers<void>()
      return (mocks.refresh.mockReturnValueOnce(p.promise), await send(s({}), s(layouts), ...fs), p)
    }
    const check = async (want: number, next: () => ReturnType<typeof senderSnapshot>[]) => {
      const [p, after] = [await pend(...next()), calls()]
      await (p.reject(new Error('stale')), settle()).then(() => send(s(layouts)))
      expect([after, calls()]).toEqual([want, want])
    }
    const ws = (l = layout) => ({ type: 'workspace' as const, key: WT, layout: l, seq: ++seq })
    await check(4, () => [s({}), s(layouts)])
    await check(6, () => [{ type: 'removed', key: WT, seq: ++seq }, ws()])
    for (const inv of [ws, () => s(layouts)]) {
      const [n0, p] = [calls(), await pend(inv())]
      await (p.reject(new Error('fail')), settle()).then(redraw).then(redraw)
      expect(calls()).toBe(n0 + 2)
    }
    const tab2 = { ...serverTerminalTab('b2', LEAF_ID, 'p2'), kind: 'browser' as const }
    const bt2 = { ...bt, id: 'b2', pageIds: ['page-2'] }
    const layoutB = { ...serverLayout([tab, tab2]), browserTabs: [bt, bt2] }
    const lB = { [WT]: layoutB }
    const [n1, a1] = [calls(), await run(s(layouts))]
    expect([a1, await run(ws(layoutB)), await run(s(lB))]).toEqual([n1, n1 + 1, n1 + 1])
    const [n2, pB] = [calls(), await pend(ws(layoutB))]
    const [mid, done] = [calls(), (await (pB.resolve(), settle()), calls())]
    expect([mid, done, await run(s(lB))]).toEqual([n2 + 1, n2 + 2, n2 + 2])
    const [nBt, fBt] = [await run(s({ [WT]: { ...layout, browserTabs: [bt0] } })), rec(layout)]
    const noTabs = fBt.type === 'records' && !('tabs' in fBt.workspaces[0]!)
    expect([noTabs, await run(fBt), await run(rec(draft('c')))]).toEqual([true, nBt + 1, nBt + 1])
    const [n3, pR] = [calls(), await pend(ws(layoutB), { type: 'removed', key: WT, seq: ++seq })]
    const [n4, pH] = [(await (pR.resolve(), settle()), calls()), await pend(ws(layoutB))]
    const afterH = (st.onStatus({ state: 'refused' }), pH.resolve(), await settle(), calls())
    expect([n4, afterH]).toEqual([n3 + 1, n4 + 1])
    const a = { remotePageId: 'a', environmentId: 'a' }
    Object.defineProperty(a, 'environmentId', { enumerable: true, get: () => (reads++, 'a') })
    const [hA, hAB] = [{ a }, { a, e: { environmentId: 'e', remotePageId: 'e' } }]
    const seqRev = (x: Record<string, typeof a>, y: Record<string, typeof a>, k = 'e') => (
      commitBrowserPageHandleOwnership(x, annotateBrowserPageHandles(y, [k]), true),
      readBrowserPageHandlesEnvRevision(k)
    )
    void (seqRev({}, hA, 'a'), (reads = 0))
    const [r1, r2, r3, r4] = [seqRev(hA, hAB), seqRev(hAB, hA), seqRev(hA, hAB), seqRev(hAB, hA)]
    expect([r1 > 0, r2, r3 > r1, r4, reads]).toEqual([true, 0, true, 0, 0])
  })

  it('keeps saving and discarding unsaved edits after pairing is refused while running', async () => {
    const patches: PureClientDesktopOverlayPatch[] = []
    const frozenListeners = new Set<(payload: { environmentId: string; frozen: boolean }) => void>()
    vi.stubGlobal('window', {
      api: {
        session: {
          setPureClientFrozen: async () =>
            frozenListeners.forEach((cb) => cb({ environmentId: ENV, frozen: true })),
          onPureClientFrozenChanged: (
            cb: (payload: { environmentId: string; frozen: boolean }) => void
          ) => {
            frozenListeners.add(cb)
            return () => {
              frozenListeners.delete(cb)
            }
          },
          savePureClientDesktopOverlay: async (
            _id: string,
            patch: PureClientDesktopOverlayPatch
          ) => {
            patches.push(patch)
            return true
          }
        }
      }
    })
    const store = harness.mirroredStore()
    harness.setServers(store, [{ ...CAPABLE, remoteClient: true }])
    harness.install(store)
    const stream = mocks.streams!.openTo(ENV)
    const sender = mainLayoutFrameSender()
    const file = {
      filePath: '/srv/refused.txt',
      relativePath: 'refused.txt',
      worktreeId: WT,
      language: 'plaintext'
    }
    const key = pureClientDraftTabKey(WT, file.filePath)
    mocks.streams!.send(
      stream,
      senderSnapshot(
        sender,
        {
          [WT]: {
            ...serverLayout([serverTerminalTab('host-tab-1', LEAF_ID, 'server-pty-1')]),
            editorFiles: [file]
          }
        },
        1
      )
    )
    await settle()

    // Pairing refused while running: contact revoked tears down the layout stream while main keeps the partition frozen.
    const prev = store.getState().runtimeStatusByEnvironmentId.get(ENV)!
    const prevSnapshot = prev.snapshot!
    store.setState({
      runtimeStatusByEnvironmentId: new Map([
        [
          ENV,
          {
            ...prev,
            snapshot: {
              ...prevSnapshot,
              verification: 'blocked',
              transport: 'disconnected'
            }
          }
        ]
      ])
    })
    await settle()
    patches.length = 0

    store.setState({
      openFiles: [{ ...file, id: 'f1', mode: 'edit', isDirty: true, runtimeEnvironmentId: ENV }],
      editorDrafts: { f1: 'typed after refusal' }
    })
    expect(await flushPureClientDesktopOverlays()).toBe(true)
    expect(patches.at(-1)?.draftsSet?.[key]?.dirtyDraftContent).toBe('typed after refusal')

    // Explicit discard while refused must still reach main.
    store.getState().markFileDirty('f1', false)
    store.getState().clearEditorDraft('f1')
    expect(await flushPureClientDesktopOverlays()).toBe(true)
    expect(patches.at(-1)?.draftsEnded).toContain(key)

    // Unfreezing from main (e.g. re-pair) stops the overlay saver.
    frozenListeners.forEach((cb) => cb({ environmentId: ENV, frozen: false }))
  })

  it.each(['held', 'offline'] as const)(
    'saves and discards unsaved edits when a frozen server is %s at launch without deleting vanished files',
    async (launchState) => {
      const patches: PureClientDesktopOverlayPatch[] = []
      vi.stubGlobal('window', {
        api: {
          session: {
            onPureClientFrozenChanged: () => () => {},
            savePureClientDesktopOverlay: async (
              _id: string,
              patch: PureClientDesktopOverlayPatch
            ) => {
              patches.push(patch)
              return true
            }
          }
        }
      })
      const file = {
        id: 'f1',
        filePath: '/srv/launch.txt',
        relativePath: 'launch.txt',
        worktreeId: WT,
        language: 'plaintext',
        mode: 'edit' as const,
        isDirty: true,
        runtimeEnvironmentId: ENV
      }
      const key = pureClientDraftTabKey(WT, file.filePath)
      const store = harness.mirroredStore()
      // Hydration already marked the server frozen from main's listPureClientFrozen().
      setPureClientPartitionFrozen(ENV, true)
      store.setState({
        openFiles: [file],
        editorDrafts: { f1: 'from last run' }
      })
      if (launchState === 'held') {
        harness.setServers(store, [{ ...CAPABLE, remoteClient: true }])
        const prev = store.getState().runtimeStatusByEnvironmentId.get(ENV)!
        const prevSnapshot = prev.snapshot!
        store.setState({
          runtimeStatusByEnvironmentId: new Map([
            [
              ENV,
              {
                ...prev,
                snapshot: {
                  ...prevSnapshot,
                  verification: 'blocked',
                  retired: true,
                  heldAtLaunch: true,
                  transport: 'disconnected'
                }
              }
            ]
          ])
        })
      } else {
        // Offline at launch: no verified status yet, so no stream opens.
        store.setState({ runtimeStatusByEnvironmentId: new Map() })
      }

      harness.install(store)
      // No stream opened, yet typing must reach main's overlay.
      store.setState({ editorDrafts: { f1: `typed while ${launchState}` } })
      expect(await flushPureClientDesktopOverlays()).toBe(true)
      expect(patches.at(-1)?.draftsSet?.[key]?.dirtyDraftContent).toBe(`typed while ${launchState}`)

      // Explicit discard while disconnected removes the draft in main.
      patches.length = 0
      store.getState().markFileDirty('f1', false)
      store.getState().clearEditorDraft('f1')
      expect(await flushPureClientDesktopOverlays()).toBe(true)
      expect(patches.at(-1)?.draftsEnded).toContain(key)

      // Type again, then let the file vanish from openFiles without an explicit discard: main must not be told to delete it.
      store.getState().markFileDirty('f1', true)
      store.getState().setEditorDraft('f1', 'kept if tab vanishes')
      expect(await flushPureClientDesktopOverlays()).toBe(true)
      patches.length = 0
      store.setState({ openFiles: [], editorDrafts: {} })
      expect(await flushPureClientDesktopOverlays()).toBe(true)
      expect(patches.flatMap((patch) => patch.draftsRemove ?? [])).not.toContain(key)
    }
  )
})
