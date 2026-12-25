// Frames that land in the gaps the e2e lanes hit: a shell title kept off the store's rows, and a
// workspace frame before main draws the tab of a file the window just opened. Each flush must equal
// the full build, and the window must keep showing what it showed.
import type * as RuntimeRpcCallModule from '../../rpc/calls/runtime-rpc-call'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LAYOUT_CACHE_ORACLE_ENV } from '../../../../../shared/workspace-layout/layout-cache-oracle-diff'
import type { WorkspaceLayoutRecordChanges } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-records'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import {
  bindAppLiveTabTitleStore,
  liveTabTitleStoreFor
} from '@/store/keyed-subscriptions/live-tab-title-store'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import { layoutApplyTestTransport } from './layout-apply-test-transport.test-fixture'
import {
  observeLayoutFrameApply,
  type LayoutFrameApplyObservation
} from './workspace-layout-frame-apply-observer'
import {
  layoutFrameApplyErrors,
  throwLayoutFrameApplyErrors
} from './workspace-layout-frame-apply-check.test-fixture'
import type { LiveTitles } from './frame-apply-live-titles'
import { isEntityOpenPending } from '../intents/layout-owner-pending-tabs'

vi.mock('../../rpc/calls/runtime-rpc-call', async (importOriginal) =>
  (await import('./layout-apply-test-transport.test-fixture')).runtimeRpcClientWithLayoutApply({
    ...(await importOriginal<typeof RuntimeRpcCallModule>()),
    callRuntimeRpc: vi.fn().mockResolvedValue({ ok: true })
  })
)
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (await import('./layout-apply-test-transport.test-fixture')).runtimeLayoutClientWithTestFrames(
    await importOriginal()
  )
)
vi.mock('@/store/index', async () => {
  const { createTestStore } = await import('@/store/testing/app-store-test-fixture')
  return { useAppStore: createTestStore() }
})

const { useAppStore: store } = await import('@/store/index')
// As the app binds its store at startup.
bindAppLiveTabTitleStore(store)

const WT = 'repo-1::/work/feature'
const NOTES = '/work/feature/notes.txt'
const SHELL_TITLE = 'user@host: /work/feature'
const SPLIT_LEAF_A = '00000000-0000-4000-8000-000000000001'
const SPLIT_LEAF_B = '00000000-0000-4000-8000-000000000002'
const SPLIT_ROOT = {
  type: 'split' as const,
  direction: 'vertical' as const,
  ratio: 0.5,
  first: { type: 'leaf' as const, leafId: SPLIT_LEAF_A },
  second: { type: 'leaf' as const, leafId: SPLIT_LEAF_B }
}

describe('frame apply races', () => {
  let main: TabsDrawnFromMain | undefined
  let seq = 1000
  const errors: string[] = []
  // A flush runs in a microtask: its oracle throw surfaces here, not in the test body.
  const onError = (error: unknown) => errors.push(String(error))
  const observations: LayoutFrameApplyObservation[] = []

  beforeEach(() => {
    vi.stubEnv(LAYOUT_CACHE_ORACLE_ENV, '1')
    vi.stubGlobal('window', { api: { worktrees: { updateMeta: vi.fn() }, ui: { set: vi.fn() } } })
    errors.length = 0
    process.on('uncaughtException', onError)
    store.setState(store.getInitialState(), true)
    store.setState({ activeWorktreeId: WT })
    observations.length = 0
    // Kept in place by the test stream, which installs its own check only when none is.
    observeLayoutFrameApply((observation) => {
      observations.push(observation)
      throwLayoutFrameApplyErrors(observation)
    })
  })

  afterEach(() => {
    process.off('uncaughtException', onError)
    main?.close()
    main = undefined
    observeLayoutFrameApply(null)
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  /** A workspace with one terminal tab main holds, drawn through a wrapper of the app store as a
   *  paired server's sync draws. */
  async function terminalInMain(): Promise<{ tabId: string; leafId: string }> {
    const tab = store.getState().createTab(WT)
    main = await drawTabsFromMain({
      getState: () => store.getState(),
      setState: (patch) => store.setState(patch),
      subscribe: (listener) => store.subscribe(listener)
    })
    await main.settle()
    const root = store.getState().terminalLayoutsByTabId[tab.id]?.root
    if (root?.type !== 'leaf') {
      throw new Error('expected a single-pane terminal')
    }
    return { tabId: tab.id, leafId: root.leafId }
  }

  async function sleepingSplitInMain(): Promise<{ tabId: string }> {
    const tab = store.getState().createTab(WT)
    store.getState().setTabLayout(tab.id, {
      root: SPLIT_ROOT,
      activeLeafId: SPLIT_LEAF_A,
      expandedLeafId: null,
      ptyIdsByLeafId: {}
    })
    main = await drawTabsFromMain({
      getState: () => store.getState(),
      setState: (patch) => store.setState(patch),
      subscribe: (listener) => store.subscribe(listener)
    })
    await main.settle()
    return { tabId: tab.id }
  }

  async function frame(changes: WorkspaceLayoutRecordChanges): Promise<void> {
    seq += 1
    layoutApplyTestTransport.emitFrame({
      type: 'records',
      epoch: 'layout-apply-test-epoch',
      seq,
      workspaces: [{ key: WT, change: 'records', ...changes }]
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
  }

  const recolored = (tabId: string) =>
    frame({
      tabs: {
        set: [
          {
            id: tabId,
            kind: 'terminal',
            entityId: tabId,
            executionHostId: LOCAL_EXECUTION_HOST_ID,
            createdAt: 1,
            customTitle: null,
            color: '#ff0000',
            isPinned: false,
            terminal: { defaultTitle: 'Terminal 1' }
          }
        ]
      }
    })

  const shellTitled = (tabId: string, leafId: string) =>
    frame({
      paneTrees: {
        set: [
          { tabId, root: { type: 'leaf', leafId }, panes: [{ leafId, liveTitle: SHELL_TITLE }] }
        ]
      }
    })

  it('a shell title the tab bar shows from its live layer equals the full build', async () => {
    const { tabId, leafId } = await terminalInMain()

    await shellTitled(tabId, leafId)

    // The title differs from "Terminal 1" in nothing that sorts or classifies the tab, so the
    // store leaves the row as it was and the tab bar reads the live layer.
    expect(store.getState().tabsByWorktree[WT]?.[0]?.title).toBe('Terminal 1')
    expect(liveTabTitleStoreFor(store).terminalTitles.get(tabId)).toBe(SHELL_TITLE)
    const entry = store.getState().unifiedTabsByWorktree[WT]?.find((tab) => tab.entityId === tabId)
    expect(liveTabTitleStoreFor(store).tabLabels.get(entry!.id)).toBe(SHELL_TITLE)
    expect(errors).toEqual([])
  })

  it('a file selected on open stays selected through frames that land before its tab', async () => {
    const { tabId, leafId } = await terminalInMain()
    layoutApplyTestTransport.answerWith('pending')
    store.getState().openFile({
      filePath: NOTES,
      relativePath: 'notes.txt',
      worktreeId: WT,
      language: 'plaintext',
      mode: 'edit'
    })
    const selected = () => ({
      file: store.getState().activeFileIdByWorktree[WT],
      type: store.getState().activeTabTypeByWorktree[WT]
    })
    expect(selected()).toEqual({ file: NOTES, type: 'editor' })

    // A frame drawn without a build, then one the workspace rebuilds for.
    await shellTitled(tabId, leafId)
    expect(selected()).toEqual({ file: NOTES, type: 'editor' })
    await recolored(tabId)
    expect(selected()).toEqual({ file: NOTES, type: 'editor' })

    layoutApplyTestTransport.answerWith('apply')
    layoutApplyTestTransport.answerPending()
    await main!.settle()
    expect(selected()).toEqual({ file: NOTES, type: 'editor' })
    expect(errors).toEqual([])
  })

  it('a selected diff stays selected through frames after its open is answered', async () => {
    const { tabId, leafId } = await terminalInMain()
    layoutApplyTestTransport.answerWith('pending')
    store.getState().openDiff(WT, NOTES, 'notes.txt', 'plaintext', false, { preview: false })
    const command = layoutApplyTestTransport.sent.at(-1)!
    // Main's frame lands before its reply.
    layoutApplyTestTransport.answerWith('apply')
    const reply = await layoutApplyTestTransport.call({ command })
    await new Promise((resolve) => setTimeout(resolve, 0))
    layoutApplyTestTransport.answerPending(reply)
    await main!.settle()

    // One frame drawn without a build, then one the workspace rebuilds for.
    await shellTitled(tabId, leafId)
    await recolored(tabId)

    expect(errors).toEqual([])
    expect(store.getState().activeFileIdByWorktree[WT]).toBe(`${WT}::diff::unstaged::notes.txt`)
    expect(store.getState().activeTabTypeByWorktree[WT]).toBe('editor')
  })

  it('a refused open leaves nothing pending and keeps no selection over a rebuild', async () => {
    const { tabId } = await terminalInMain()
    layoutApplyTestTransport.answerWith({ refuse: 'invalid_params' })
    store.getState().openFile({
      filePath: NOTES,
      relativePath: 'notes.txt',
      worktreeId: WT,
      language: 'plaintext',
      mode: 'edit'
    })
    await main!.settle()
    await recolored(tabId)

    expect(isEntityOpenPending(WT, NOTES)).toBe(false)
    expect(store.getState().activeFileIdByWorktree[WT]).not.toBe(NOTES)
    expect(errors).toEqual([])
  })

  it('resolves activeLeafId like a full build when an inactive split sibling binds ahead of its binding frame', async () => {
    const { tabId } = await sleepingSplitInMain()
    const before = store.getState().terminalLayoutsByTabId[tabId]!

    // Inactive sibling finishes resuming and writes its PTY binding locally while activeLeafId stays on the unbound pane.
    store.getState().setTabLayout(tabId, {
      ...before,
      activeLeafId: SPLIT_LEAF_A,
      ptyIdsByLeafId: { [SPLIT_LEAF_B]: 'pty-b' }
    })

    // Main's binding frame for the sibling arrives with the same ptyIdsByLeafId map the store already holds.
    await frame({
      bindings: {
        set: [{ leafId: SPLIT_LEAF_B, ptyId: 'pty-b' }]
      }
    })

    expect(errors).toEqual([])
    expect(store.getState().terminalLayoutsByTabId[tabId]?.activeLeafId).toBe(SPLIT_LEAF_B)
    expect(store.getState().terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId).toEqual({
      [SPLIT_LEAF_B]: 'pty-b'
    })

    // Active pane finishes resuming and restores activeLeafId before main's second binding frame flushes.
    store.getState().setTabLayout(tabId, {
      ...store.getState().terminalLayoutsByTabId[tabId]!,
      activeLeafId: SPLIT_LEAF_A,
      ptyIdsByLeafId: { [SPLIT_LEAF_B]: 'pty-b', [SPLIT_LEAF_A]: 'pty-a' }
    })
    await frame({
      bindings: {
        set: [{ leafId: SPLIT_LEAF_A, ptyId: 'pty-a' }]
      }
    })

    expect(errors).toEqual([])
    expect(store.getState().terminalLayoutsByTabId[tabId]?.activeLeafId).toBe(SPLIT_LEAF_A)
    expect(store.getState().terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId).toEqual({
      [SPLIT_LEAF_A]: 'pty-a',
      [SPLIT_LEAF_B]: 'pty-b'
    })
  })

  it('reconciles pane bindings and activeLeafId on a live-title-only frame when a pane wrote ahead of main', async () => {
    const { tabId } = await sleepingSplitInMain()
    const before = store.getState().terminalLayoutsByTabId[tabId]!

    // Inactive sibling writes its binding locally before main sends any bindings frame.
    store.getState().setTabLayout(tabId, {
      ...before,
      activeLeafId: SPLIT_LEAF_A,
      ptyIdsByLeafId: { [SPLIT_LEAF_B]: 'pty-b' }
    })

    // A live-title-only paneTrees frame flushes while main's cache still has no bindings.
    await frame({
      paneTrees: {
        set: [
          {
            tabId,
            root: SPLIT_ROOT,
            panes: [{ leafId: SPLIT_LEAF_A }, { leafId: SPLIT_LEAF_B, liveTitle: SHELL_TITLE }]
          }
        ]
      }
    })

    expect(errors).toEqual([])
    expect(store.getState().terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId).toEqual({})
    expect(store.getState().terminalLayoutsByTabId[tabId]?.activeLeafId).toBe(SPLIT_LEAF_A)

    // Once main's cache binds the sibling, a live-title-only frame also resolves an unbound activeLeafId.
    await frame({
      bindings: {
        set: [{ leafId: SPLIT_LEAF_B, ptyId: 'pty-b' }]
      }
    })
    store.getState().setTabLayout(tabId, {
      ...store.getState().terminalLayoutsByTabId[tabId]!,
      activeLeafId: SPLIT_LEAF_A,
      ptyIdsByLeafId: { [SPLIT_LEAF_B]: 'pty-b' }
    })
    await frame({
      paneTrees: {
        set: [
          {
            tabId,
            root: SPLIT_ROOT,
            panes: [{ leafId: SPLIT_LEAF_A }, { leafId: SPLIT_LEAF_B, liveTitle: 'Updated title' }]
          }
        ]
      }
    })

    expect(errors).toEqual([])
    expect(store.getState().terminalLayoutsByTabId[tabId]?.activeLeafId).toBe(SPLIT_LEAF_B)
  })

  it('keeps activeLeafId on a still-resuming pane during unmounted phone wake when the sibling binds first', async () => {
    const { tabId } = await sleepingSplitInMain()

    // Phone wake starts both panes on an unmounted tab (no local renderer binding writes).
    await frame({
      bindings: {
        set: [
          { leafId: SPLIT_LEAF_A, status: 'starting' },
          { leafId: SPLIT_LEAF_B, status: 'starting' }
        ]
      }
    })
    expect(errors).toEqual([])
    expect(store.getState().terminalLayoutsByTabId[tabId]?.activeLeafId).toBe(SPLIT_LEAF_A)

    // Inactive sibling finishes resuming first while the active pane is still starting.
    await frame({
      bindings: {
        set: [{ leafId: SPLIT_LEAF_B, ptyId: 'pty-b' }]
      }
    })
    expect(errors).toEqual([])
    expect(store.getState().terminalLayoutsByTabId[tabId]?.activeLeafId).toBe(SPLIT_LEAF_A)
    expect(store.getState().terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId).toEqual({
      [SPLIT_LEAF_B]: 'pty-b'
    })

    // Active pane finishes resuming second; focus remains on it without needing a mounted manager.
    await frame({
      bindings: {
        set: [{ leafId: SPLIT_LEAF_A, ptyId: 'pty-a' }]
      }
    })
    expect(errors).toEqual([])
    expect(store.getState().terminalLayoutsByTabId[tabId]?.activeLeafId).toBe(SPLIT_LEAF_A)
    expect(store.getState().terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId).toEqual({
      [SPLIT_LEAF_A]: 'pty-a',
      [SPLIT_LEAF_B]: 'pty-b'
    })
  })

  it('moves activeLeafId to the bound sibling when a resuming pane fails or ends without binding', async () => {
    const { tabId } = await sleepingSplitInMain()

    await frame({
      bindings: {
        set: [
          { leafId: SPLIT_LEAF_A, status: 'starting' },
          { leafId: SPLIT_LEAF_B, ptyId: 'pty-b' }
        ]
      }
    })
    expect(errors).toEqual([])
    expect(store.getState().terminalLayoutsByTabId[tabId]?.activeLeafId).toBe(SPLIT_LEAF_A)

    // Resume fails: the failed pane must not hold focus over the live bound sibling.
    await frame({
      bindings: {
        set: [{ leafId: SPLIT_LEAF_A, status: 'failed', statusReason: 'spawn failed' }]
      }
    })
    expect(errors).toEqual([])
    expect(store.getState().terminalLayoutsByTabId[tabId]?.activeLeafId).toBe(SPLIT_LEAF_B)

    // Start cleared without binding (status removed) also falls back to the bound sibling.
    store.getState().setTabLayout(tabId, {
      ...store.getState().terminalLayoutsByTabId[tabId]!,
      activeLeafId: SPLIT_LEAF_A
    })
    await frame({
      bindings: {
        set: [{ leafId: SPLIT_LEAF_A, status: 'resuming' }]
      }
    })
    expect(errors).toEqual([])
    expect(store.getState().terminalLayoutsByTabId[tabId]?.activeLeafId).toBe(SPLIT_LEAF_A)

    await frame({
      bindings: {
        removed: [SPLIT_LEAF_A]
      }
    })
    expect(errors).toEqual([])
    expect(store.getState().terminalLayoutsByTabId[tabId]?.activeLeafId).toBe(SPLIT_LEAF_B)
  })

  describe('the oracle still fails a title the tab bar shows wrong', () => {
    const only = (terminal: Record<string, string>, label: Record<string, string>): LiveTitles => ({
      terminal: (id) => terminal[id],
      label: (id) => label[id]
    })

    /** A rebuild's observation for a workspace whose frames publish no live title. */
    async function rebuildObservation(): Promise<{
      observation: LayoutFrameApplyObservation
      tabId: string
      entryId: string
    }> {
      const { tabId } = await terminalInMain()
      await recolored(tabId)
      const observation = observations.at(-1)!
      expect(layoutFrameApplyErrors(observation)).toEqual([])
      const entryId = store
        .getState()
        .unifiedTabsByWorktree[WT]!.find((tab) => tab.entityId === tabId)!.id
      return { observation, tabId, entryId }
    }

    it('a wrong live title the flush wrote', async () => {
      const { observation, tabId, entryId } = await rebuildObservation()
      const wrong = only({ [tabId]: 'wrong@host' }, { [entryId]: 'wrong@host' })

      const errors = layoutFrameApplyErrors({
        ...observation,
        liveTitles: { before: only({}, {}), after: wrong }
      })

      expect(errors.join('\n')).toContain('wrong@host')
    })

    it('a stale live title the flush left over a title the frames reverted', async () => {
      const { observation, tabId, entryId } = await rebuildObservation()
      const stale = only({ [tabId]: 'old@host' }, { [entryId]: 'old@host' })
      const reverted = Object.fromEntries(
        Object.entries(observation.cache).map(([key, layout]) => [
          key,
          {
            ...layout,
            tabs: layout.tabs.map((tab) =>
              tab.entityId === tabId && tab.terminal
                ? {
                    ...tab,
                    terminal: {
                      ...tab.terminal,
                      panes: tab.terminal.panes.map((pane) => ({
                        ...pane,
                        liveTitle: 'Terminal 1'
                      }))
                    }
                  }
                : tab
            )
          }
        ])
      )

      const errors = layoutFrameApplyErrors({
        ...observation,
        cache: reverted,
        liveTitles: { before: stale, after: stale }
      })

      expect(errors.join('\n')).toContain('old@host')
    })
  })
})
