import { afterEach, describe, expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import type { WorkspaceShare } from '../../../shared/window-ownership/window-group-claims'
import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceLayoutStreamFrame } from '../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import { WindowGroupShareProjector } from '../terminal/surface/window-layout-group-share'
import { RemoteServerDesktopOverlayStore } from './remote-server-desktop-overlay-store'
import { RemoteServerLayoutCache } from './remote-server-layout-cache'
import {
  applyRemoteDesktopOverlayPatch,
  createDesktopOnlyHeldOutsideWindowCheck
} from './remote-server-overlay-drafts'
import { RemoteServerPureClientPartitions } from './remote-server-pure-client-partitions'
import { RemoteServerWindowFanout } from './remote-server-window-fanout'

const ENV = 'env-fanout-1'
const HOST_ID = toRuntimeExecutionHostId(ENV)
const WS_A = 'repo::/ws-a'
const WS_B = 'repo::/ws-b'
const LEAF_1 = '11111111-1111-4111-8111-111111111111'
const LEAF_2 = '22222222-2222-4222-8222-222222222222'

function makeLayout(worktreeId: string): PublishedWorkspaceLayout {
  return {
    worktreeId,
    groups: [
      { id: 'g-1', tabIds: ['tab-1'] },
      { id: 'g-2', tabIds: ['tab-2'] }
    ],
    tabs: [
      {
        id: 'tab-1',
        kind: 'terminal',
        entityId: 'tab-1',
        executionHostId: 'local',
        createdAt: 1,
        customTitle: null,
        color: null,
        terminal: { root: { type: 'leaf', leafId: LEAF_1 }, panes: [{ leafId: LEAF_1 }] }
      },
      {
        id: 'tab-2',
        kind: 'terminal',
        entityId: 'tab-2',
        executionHostId: 'local',
        createdAt: 2,
        customTitle: null,
        color: null,
        terminal: { root: { type: 'leaf', leafId: LEAF_2 }, panes: [{ leafId: LEAF_2 }] }
      }
    ],
    editorFiles: [],
    browserTabs: []
  }
}

describe('RemoteServerWindowFanout (ipc#8 and ipc#10)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('emits removed in the epoch branch of publishOwnerChange when a workspace was removed while held (ipc#8)', () => {
    const cache = new RemoteServerLayoutCache(ENV)
    const shareOf = (): WorkspaceShare => ({ kind: 'all' })
    const fanout = new RemoteServerWindowFanout(cache, shareOf, () => {})

    const frames: WorkspaceLayoutStreamFrame[] = []
    const sub = fanout.subscribe({
      subscriptionId: 'sub-main',
      windowKey: MAIN_WINDOW_KEY,
      emit: (frame) => frames.push(frame)
    })

    const snap = cache.applyFrame({
      type: 'snapshot',
      epoch: 'ep-1',
      seq: 1,
      workspaces: [{ key: WS_A, layout: makeLayout(WS_A) }]
    })
    expect(snap.kind).toBe('reset')
    if (snap.kind !== 'resync') {
      fanout.fanout(snap)
    }
    expect(frames).toHaveLength(1)
    expect(frames[0]?.type).toBe('snapshot')

    // Hold WS_A during an in-flight transfer while another client removes it on the server.
    const release = fanout.holdWorkspace(WS_A)
    const removed = cache.applyFrame({
      type: 'records',
      epoch: 'ep-1',
      seq: 2,
      workspaces: [{ key: WS_A, change: 'removed' }]
    })
    expect(removed.kind).toBe('records')
    if (removed.kind !== 'resync') {
      fanout.fanout(removed)
    }
    // Held: nothing emitted yet.
    expect(frames).toHaveLength(1)

    // Releasing the hold flushes heldDirty via publishOwnerChange; the missing layout must emit `removed`.
    release(true)
    expect(frames).toHaveLength(2)
    expect(frames[1]).toEqual({
      type: 'records',
      epoch: 'ep-1',
      seq: 1,
      sourceSeq: 2,
      workspaces: [{ key: WS_A, change: 'removed' }]
    })

    sub.unsubscribe()
  })

  it('forgets split group projections for workspaces removed across an epoch reset (ipc#10)', () => {
    const cache = new RemoteServerLayoutCache(ENV)
    const shares = new Map<WorkspaceIdentity, WorkspaceShare>([
      [workspaceIdentityOf(HOST_ID, WS_A), { kind: 'groups', groupIds: new Set(['g-1']) }],
      [workspaceIdentityOf(HOST_ID, WS_B), { kind: 'groups', groupIds: new Set(['g-1']) }]
    ])
    const fanout = new RemoteServerWindowFanout(
      cache,
      (_windowKey, ws) => shares.get(ws) ?? { kind: 'none' },
      () => {}
    )

    const frames: WorkspaceLayoutStreamFrame[] = []
    const sub = fanout.subscribe({
      subscriptionId: 'sub-tab',
      windowKey: 'win-tab',
      emit: (frame) => frames.push(frame)
    })

    const snap1 = cache.applyFrame({
      type: 'snapshot',
      epoch: 'ep-1',
      seq: 1,
      workspaces: [
        { key: WS_A, layout: makeLayout(WS_A) },
        { key: WS_B, layout: makeLayout(WS_B) }
      ]
    })
    if (snap1.kind !== 'resync') {
      fanout.fanout(snap1)
    }

    const forgetSpy = vi.spyOn(WindowGroupShareProjector.prototype, 'forget')

    // Server restarts with a new epoch where WS_A no longer exists.
    const snap2 = cache.applyFrame({
      type: 'snapshot',
      epoch: 'ep-2',
      seq: 1,
      workspaces: [{ key: WS_B, layout: makeLayout(WS_B) }]
    })
    expect(snap2.kind).toBe('reset')
    if (snap2.kind !== 'resync') {
      fanout.fanout(snap2)
    }

    expect(forgetSpy).toHaveBeenCalledWith(WS_A)
    expect(forgetSpy).toHaveBeenCalledWith(WS_B)

    sub.unsubscribe()
  })

  it('preserves and attaches desktop-overlay pages across slow pop-out, return, cache reads, and close', () => {
    const cache = new RemoteServerLayoutCache(ENV)
    const overlayStore = new RemoteServerDesktopOverlayStore()
    const base = makeLayout(WS_A)
    const layout: PublishedWorkspaceLayout = {
      ...base,
      groups: [
        { id: 'g-1', tabIds: ['tab-1'] },
        { id: 'g-2', tabIds: ['tab-br-doc'] }
      ],
      tabs: [
        base.tabs[0]!,
        {
          id: 'tab-br-doc',
          kind: 'browser',
          entityId: 'br-doc',
          executionHostId: 'local',
          createdAt: 2,
          customTitle: null,
          color: null
        }
      ],
      browserTabs: [
        {
          id: 'br-doc',
          sessionProfileId: null,
          pageIds: ['page-doc'],
          createdAt: 2,
          clientHost: { browserHostClientId: 'host-a', desktopOnly: true, savedAt: 2 }
        }
      ]
    }
    const overlayPage = {
      id: 'page-doc',
      workspaceId: 'br-doc',
      worktreeId: WS_A,
      url: 'about:blank',
      title: 'report.html',
      loading: false,
      faviconUrl: null,
      canGoBack: false,
      canGoForward: false,
      loadError: null,
      createdAt: 2,
      browserRuntimeEnvironmentId: null
    }
    let mainShare: WorkspaceShare = { kind: 'groups', groupIds: new Set(['g-1']) }
    let popoutShare: WorkspaceShare = { kind: 'groups', groupIds: new Set(['g-2']) }
    const shareFor = (w: string) => (w === MAIN_WINDOW_KEY ? mainShare : popoutShare)
    const fanout = new RemoteServerWindowFanout(
      cache,
      shareFor,
      () => {},
      () => overlayStore.getMerged(ENV)
    )
    const snap = cache.applyFrame({
      type: 'snapshot',
      epoch: 'ep-1',
      seq: 1,
      workspaces: [{ key: WS_A, layout }]
    })
    if (snap.kind !== 'resync') {
      fanout.fanout(snap)
    }
    overlayStore.applyPatch(ENV, MAIN_WINDOW_KEY, { browserPagesSet: { 'br-doc': [overlayPage] } })
    expect(overlayStore.getMerged(ENV)).toBe(overlayStore.getMerged(ENV))
    const removeFromMain = () =>
      overlayStore.applyPatch(ENV, MAIN_WINDOW_KEY, { browserPagesRemove: ['br-doc'] }, undefined, {
        browserTab: createDesktopOnlyHeldOutsideWindowCheck(cache, shareFor, ENV, MAIN_WINDOW_KEY)
      })
    // Source window drops the popped-out tab before the booting pop-out window subscribes.
    removeFromMain()
    expect(overlayStore.getMerged(ENV)?.browserPagesByWorkspace?.['br-doc']).toEqual([overlayPage])

    const mainFrames: WorkspaceLayoutStreamFrame[] = []
    const popoutFrames: WorkspaceLayoutStreamFrame[] = []
    const subMain = fanout.subscribe({
      subscriptionId: 's1',
      windowKey: MAIN_WINDOW_KEY,
      emit: (f) => mainFrames.push(f)
    })
    const subPop = fanout.subscribe({
      subscriptionId: 's2',
      windowKey: 'win-pop',
      emit: (f) => popoutFrames.push(f)
    })
    expect(
      popoutFrames[0]?.type === 'snapshot' &&
        popoutFrames[0].workspaces[0]?.layout.browserPagesByWorkspace?.['br-doc']
    ).toEqual([overlayPage])

    // Returning g-2 to main upgrades the owner-change delta to a layout carrying overlay pages.
    mainShare = { kind: 'groups', groupIds: new Set(['g-1', 'g-2']) }
    popoutShare = { kind: 'none' }
    fanout.publishOwnerChange([workspaceIdentityOf(HOST_ID, WS_A)])
    const returned = mainFrames.at(-1)
    const wsChange = returned?.type === 'records' ? returned.workspaces[0] : undefined
    expect(
      wsChange?.change === 'layout' && wsChange.layout.browserPagesByWorkspace?.['br-doc']
    ).toEqual([overlayPage])

    // Closing the tab while main owns its group removes it from the overlay and invalidates cache.
    removeFromMain()
    expect(overlayStore.getMerged(ENV)).toBeNull()
    subMain.unsubscribe()
    subPop.unsubscribe()
    overlayStore.dispose()
  })

  it('sends an unsaved text along with its tab and keeps it until the new window has saved it', () => {
    const cache = new RemoteServerLayoutCache(ENV)
    const partitions = new RemoteServerPureClientPartitions()
    partitions.onPureClientActivated(ENV)
    const editorRow = (id: string, entityId: string) => ({
      id,
      kind: 'editor' as const,
      entityId,
      executionHostId: 'local' as const,
      createdAt: 1,
      customTitle: null,
      color: null
    })
    const file = (name: string) => ({
      filePath: `/ws-a/${name}`,
      relativePath: name,
      worktreeId: WS_A,
      language: 'plaintext'
    })
    const applied = cache.applyFrame({
      type: 'snapshot',
      epoch: 'ep-1',
      seq: 1,
      workspaces: [
        {
          key: WS_A,
          layout: {
            worktreeId: WS_A,
            groups: [
              { id: 'g-1', tabIds: ['tab-a'] },
              { id: 'g-2', tabIds: ['tab-b'] }
            ],
            tabs: [editorRow('tab-a', '/ws-a/a.txt'), editorRow('tab-b', '/ws-a/b.txt')],
            editorFiles: [file('a.txt'), file('b.txt')],
            browserTabs: []
          }
        }
      ]
    })
    expect(applied.kind).toBe('reset')
    let mainShare: WorkspaceShare = { kind: 'all' }
    let tabWindowShare: WorkspaceShare = { kind: 'none' }
    const shareForWindow = (w: string) => (w === MAIN_WINDOW_KEY ? mainShare : tabWindowShare)
    const layouts = { cacheFor: () => cache, shareForWindow, partitions }
    const fanout = new RemoteServerWindowFanout(
      cache,
      shareForWindow,
      () => {},
      () => partitions.readDesktopOverlay(ENV)
    )
    const keptTexts = () =>
      partitions
        .readDesktopOverlay(ENV)
        ?.openFilesWithDrafts?.[WS_A]?.map((kept) => kept.dirtyDraftContent)
    const [keyA, keyB] = [`${WS_A}\0/ws-a/a.txt`, `${WS_A}\0/ws-a/b.txt`]
    applyRemoteDesktopOverlayPatch(layouts, ENV, MAIN_WINDOW_KEY, {
      draftsSet: {
        [keyA]: { ...file('a.txt'), dirtyDraftContent: 'text a' },
        [keyB]: { ...file('b.txt'), dirtyDraftContent: 'text b', fromProjectMove: true }
      }
    })

    mainShare = { kind: 'groups', groupIds: new Set(['g-1']) }
    tabWindowShare = { kind: 'groups', groupIds: new Set(['g-2']) }
    // The old window lets go of b.txt before the new one has started, and saved a.txt itself.
    applyRemoteDesktopOverlayPatch(layouts, ENV, MAIN_WINDOW_KEY, { draftsRemove: [keyA, keyB] })
    expect(keptTexts()).toEqual(['text b'])

    const frames: WorkspaceLayoutStreamFrame[] = []
    fanout.subscribe({
      subscriptionId: 's-tab',
      windowKey: 'tab-window',
      emit: (frame) => frames.push(frame)
    })
    expect(frames[0]?.type === 'snapshot' && frames[0].workspaces[0]?.layout.editorDrafts).toEqual({
      'editor::env-fanout-1:%2Fws-a%2Fb.txt': { dirtyDraftContent: 'text b', fromProjectMove: true }
    })

    // The new window goes away before it saved: the tab is back in main, with its text.
    const mainFrames: WorkspaceLayoutStreamFrame[] = []
    fanout.subscribe({
      subscriptionId: 's-main',
      windowKey: MAIN_WINDOW_KEY,
      emit: (frame) => mainFrames.push(frame)
    })
    const textBackInMain = (): string | undefined => {
      mainShare = { kind: 'groups', groupIds: new Set(['g-1', 'g-2']) }
      tabWindowShare = { kind: 'none' }
      fanout.publishOwnerChange([workspaceIdentityOf(HOST_ID, WS_A)])
      const frame = mainFrames.at(-1)
      const change = frame?.type === 'records' ? frame.workspaces[0] : undefined
      const drafts = change?.change === 'layout' ? change.layout.editorDrafts : undefined
      return Object.values(drafts ?? {})[0]?.dirtyDraftContent
    }
    expect(textBackInMain()).toBe('text b')

    mainShare = { kind: 'groups', groupIds: new Set(['g-1']) }
    tabWindowShare = { kind: 'groups', groupIds: new Set(['g-2']) }
    fanout.publishOwnerChange([workspaceIdentityOf(HOST_ID, WS_A)])
    applyRemoteDesktopOverlayPatch(layouts, ENV, 'tab-window', {
      draftsSet: { [keyB]: { ...file('b.txt'), dirtyDraftContent: 'typed there' } }
    })
    expect(textBackInMain()).toBe('typed there')

    mainShare = { kind: 'groups', groupIds: new Set(['g-1']) }
    tabWindowShare = { kind: 'groups', groupIds: new Set(['g-2']) }
    // Saved or discarded in the new window: no copy stays.
    applyRemoteDesktopOverlayPatch(layouts, ENV, 'tab-window', { draftsRemove: [keyB] })
    expect(keptTexts()).toBeUndefined()
    partitions.dispose()
  })

  it('keeps the text of a workspace another window took over while its server was never reached', () => {
    const partitions = new RemoteServerPureClientPartitions()
    partitions.onPureClientActivated(ENV)
    let share: WorkspaceShare = { kind: 'all' }
    const layouts = {
      cacheFor: () => new RemoteServerLayoutCache(ENV),
      shareForWindow: () => share,
      partitions
    }
    const key = `${WS_A}\0/ws-a/a.txt`
    const draft = {
      filePath: '/ws-a/a.txt',
      relativePath: 'a.txt',
      worktreeId: WS_A,
      language: 'plaintext',
      dirtyDraftContent: 'text'
    }
    const setThenRemove = () => {
      applyRemoteDesktopOverlayPatch(layouts, ENV, MAIN_WINDOW_KEY, { draftsSet: { [key]: draft } })
      applyRemoteDesktopOverlayPatch(layouts, ENV, MAIN_WINDOW_KEY, { draftsRemove: [key] })
      return partitions.readDesktopOverlay(ENV)?.openFilesWithDrafts?.[WS_A]
    }
    expect(setThenRemove()).toBeUndefined()
    share = { kind: 'none' }
    expect(setThenRemove()).toEqual([draft])
    partitions.dispose()
  })

  it('tracks desktop-only browser tab ownership across group moves, flag changes, removals, and resnapshots', () => {
    const cache = new RemoteServerLayoutCache(ENV)
    const browserRow = (id: string, entityId: string) => ({
      id,
      kind: 'browser' as const,
      entityId,
      executionHostId: 'local' as const,
      createdAt: 1,
      customTitle: null,
      color: null
    })
    const browserRecord = (
      id: string,
      desktopOnly = true
    ): PublishedWorkspaceLayout['browserTabs'][number] => ({
      id,
      sessionProfileId: null,
      pageIds: [`page-${id}`],
      createdAt: 1,
      ...(desktopOnly
        ? { clientHost: { browserHostClientId: 'host-a', desktopOnly: true, savedAt: 1 } }
        : {})
    })
    const splitLayout = (
      groups: PublishedWorkspaceLayout['groups'],
      desktopOnly = true
    ): PublishedWorkspaceLayout => ({
      worktreeId: WS_A,
      groups,
      tabs: [browserRow('tab-br-1', 'br-1'), browserRow('tab-br-orphan', 'br-orphan')],
      editorFiles: [],
      browserTabs: [browserRecord('br-1', desktopOnly), browserRecord('br-orphan')]
    })
    const otherLayout: PublishedWorkspaceLayout = {
      worktreeId: WS_B,
      groups: [{ id: 'g-b', tabIds: ['tab-b'] }],
      tabs: [browserRow('tab-b', 'br-b')],
      editorFiles: [],
      browserTabs: [browserRecord('br-b')]
    }

    const shares = new Map<WorkspaceIdentity, WorkspaceShare>([
      [workspaceIdentityOf(HOST_ID, WS_A), { kind: 'groups', groupIds: new Set(['g-1']) }],
      [workspaceIdentityOf(HOST_ID, WS_B), { kind: 'none' }]
    ])
    const check = () =>
      createDesktopOnlyHeldOutsideWindowCheck(
        cache,
        (_win, ws) => shares.get(ws) ?? { kind: 'all' },
        ENV,
        MAIN_WINDOW_KEY
      )!

    const inG1 = [
      { id: 'g-1', tabIds: ['tab-br-1'] },
      { id: 'g-2', tabIds: [] }
    ]
    const inG2 = [
      { id: 'g-1', tabIds: [] },
      { id: 'g-2', tabIds: ['tab-br-1'] }
    ]

    cache.applyFrame({
      type: 'snapshot',
      epoch: 'ep-1',
      seq: 1,
      workspaces: [
        { key: WS_A, layout: splitLayout(inG1) },
        { key: WS_B, layout: otherLayout }
      ]
    })
    expect([check()('br-1'), check()('br-orphan'), check()('br-b')]).toEqual([false, false, true])

    // Move br-1 from g-1 into g-2 via records delta -> now held outside main's share.
    cache.applyFrame({
      type: 'records',
      epoch: 'ep-1',
      seq: 2,
      workspaces: [{ key: WS_A, change: 'records', workspace: { worktreeId: WS_A, groups: inG2 } }]
    })
    expect(check()('br-1')).toBe(true)

    // Same-epoch resnapshot moving br-1 back to g-1 and dropping WS_B updates the index.
    cache.applyFrame({
      type: 'snapshot',
      epoch: 'ep-1',
      seq: 3,
      workspaces: [{ key: WS_A, layout: splitLayout(inG1) }]
    })
    expect([check()('br-1'), check()('br-b')]).toEqual([false, false])

    // Dropping desktopOnly clears ownership even in g-2; restoring then removing WS_A clears it again.
    cache.applyFrame({ type: 'workspace', key: WS_A, seq: 4, layout: splitLayout(inG2, false) })
    expect(check()('br-1')).toBe(false)
    cache.applyFrame({ type: 'workspace', key: WS_A, seq: 5, layout: splitLayout(inG2) })
    expect(check()('br-1')).toBe(true)
    cache.applyFrame({ type: 'removed', key: WS_A, seq: 6 })
    expect(check()('br-1')).toBe(false)

    // Epoch reset snapshot clears stale tabs from the prior epoch.
    cache.applyFrame({
      type: 'snapshot',
      epoch: 'ep-2',
      seq: 1,
      workspaces: [{ key: WS_A, layout: splitLayout(inG2) }]
    })
    expect(check()('br-1')).toBe(true)
    cache.applyFrame({ type: 'snapshot', epoch: 'ep-3', seq: 1, workspaces: [] })
    expect(check()('br-1')).toBe(false)
  })

  it('attaches overlay pages on same-epoch records fanout when a desktopOnly browser tab arrives', () => {
    const cache = new RemoteServerLayoutCache(ENV)
    const overlayPage = {
      id: 'page-backed',
      workspaceId: 'br-backed',
      worktreeId: WS_A,
      url: 'https://example.com/backed',
      title: 'Backed Docs',
      loading: false,
      faviconUrl: null,
      canGoBack: false,
      canGoForward: false,
      loadError: null,
      createdAt: 2,
      browserRuntimeEnvironmentId: null
    }
    const fanout = new RemoteServerWindowFanout(
      cache,
      () => ({ kind: 'all' }),
      () => {},
      () => ({
        openFilesWithDrafts: {},
        browserPagesByWorkspace: { 'br-backed': [overlayPage] }
      })
    )
    const base = makeLayout(WS_A)
    const snap1 = cache.applyFrame({
      type: 'snapshot',
      epoch: 'ep-1',
      seq: 1,
      workspaces: [{ key: WS_A, layout: base }]
    })
    if (snap1.kind !== 'resync') {
      fanout.fanout(snap1)
    }
    const frames: WorkspaceLayoutStreamFrame[] = []
    const sub = fanout.subscribe({
      subscriptionId: 'sub-records',
      windowKey: MAIN_WINDOW_KEY,
      emit: (f) => frames.push(f)
    })
    const layout: PublishedWorkspaceLayout = {
      ...base,
      groups: [{ id: 'g-1', tabIds: ['tab-1', 'tab-backed'] }],
      tabs: [
        ...base.tabs,
        {
          id: 'tab-backed',
          kind: 'browser',
          entityId: 'br-backed',
          executionHostId: 'local',
          createdAt: 2,
          customTitle: null,
          color: null
        }
      ],
      browserTabs: [
        {
          id: 'br-backed',
          pageIds: ['page-backed'],
          createdAt: 2,
          clientHost: { browserHostClientId: 'host-a', desktopOnly: true, savedAt: 2 }
        }
      ]
    }
    const snap2 = cache.applyFrame({
      type: 'snapshot',
      epoch: 'ep-1',
      seq: 2,
      workspaces: [{ key: WS_A, layout }]
    })
    expect(snap2.kind).toBe('records')
    if (snap2.kind !== 'resync') {
      fanout.fanout(snap2)
    }
    const last = frames.at(-1)
    const change = last?.type === 'records' ? last.workspaces[0] : undefined
    expect(
      change?.change === 'layout' ? change.layout.browserPagesByWorkspace?.['br-backed'] : undefined
    ).toEqual([overlayPage])
    sub.unsubscribe()
  })
})
