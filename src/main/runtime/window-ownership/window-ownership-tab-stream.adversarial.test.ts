// Adversarial tests for PR #57342: PTY output across holder moves, in-place session writes, and share changes without a frame.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { getDefaultUIState } from '../../../shared/orca-profiles/constants'
import {
  MAIN_WINDOW_KEY,
  projectIdentityOf,
  workspaceIdentityOf
} from '../../../shared/window-ownership/window-claims'
import type { WorkspaceShare } from '../../../shared/window-ownership/window-group-claims'
import { wt } from '../../../shared/window-ownership/window-ownership.test-fixture'
import { projectLayoutGroups } from '../../../shared/workspace-layout/client-views/workspace-layout-group-projection'
import {
  build,
  testContext,
  WS
} from '../../../shared/workspace-layout/commands/workspace-layout-command.test-fixture'
import { editorFileKey } from '../../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import { emptyLayoutBeside } from '../../../shared/workspace-layout/invariants/workspace-layout-model-rules'
import { loadWorkspaceLayoutWithoutReport } from '../../../shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import { saveWorkspaceLayout } from '../../../shared/workspace-layout/persistence/workspace-layout-save'
import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { applyWorkspaceLayoutRecordChange } from '../../../shared/workspace-layout/published-layout/workspace-layout-records'
import type { WorkspaceLayoutStreamEvent } from '../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import { applyLayoutCommand } from '../../../shared/workspace-layout/workspace-layout-commands'
import type { LayoutCommand } from '../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceLayoutModel } from '../../../shared/workspace-layout/workspace-layout-model'
import type { WorkspaceSessionPartitionId } from '../../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import { _resetHiddenRendererPtyDeliveryGateForTest } from '../../ipc/pty/delivery/pty-hidden-delivery-gate'
import {
  disposeActivePtyWindowHolders,
  movePtyToWindow
} from '../../ipc/pty/delivery/pty-window-holder'
import { FakeWindow, setupHarness } from '../../ipc/pty/delivery/pty-window-holder-test-harness'
import {
  activeRendererPtys,
  interactiveOutputCharsByPty,
  lastInputAtByPty,
  ptySizes,
  rendererVisibilityKnownPtys,
  visibleRendererPtys
} from '../../ipc/pty/delivery/visibility-state'
import { ptyIncarnationById, ptyOwnership } from '../../ipc/pty/provider/ownership-state'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../ipc/pty/provider/registry'
import { setPtyHostBindings } from '../../ipc/pty/pty-host-bindings'
import { disposePtyIpc } from '../../ipc/pty/register-handlers'
import type { PartitionHeldLayout } from '../../persistence/loading-store/workspace-sessions/held-layouts'
import { commitLayoutCommand } from '../../persistence/terminal-topology/command-application/layout-command-commit'
import {
  addTerminal,
  fleet,
  key,
  leaf
} from '../../persistence/terminal-topology/pane-admission/pane-admission-slice.test-fixture'
import type { TerminalTopologyCommitContext } from '../../persistence/terminal-topology/terminal-topology-commit'
import { WorkspaceLayoutStream } from '../terminal/surface/workspace-layout-stream'
import { WindowOwnershipService } from './window-ownership'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import { fenceWindowViewRecord } from './window-view-split-fence'

vi.mock('../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

const HOST = LOCAL_EXECUTION_HOST_ID
const WS_ID = workspaceIdentityOf(HOST, WS)
const REPO = WS.split('::')[0]!

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value)) {
      deepFreeze(child)
    }
  }
  return value
}

function replayEvents(
  snapshot: { key: string; layout: PublishedWorkspaceLayout }[],
  events: readonly WorkspaceLayoutStreamEvent[],
  targetKey: string
): PublishedWorkspaceLayout | undefined {
  const drawn = new Map(snapshot.map((entry) => [entry.key, entry.layout]))
  let last = 0
  for (const event of events) {
    expect(event.seq).toBe(last + 1)
    last = event.seq!
    if (event.type === 'records') {
      for (const change of event.workspaces) {
        const next = applyWorkspaceLayoutRecordChange(drawn.get(change.key), change)
        if (next) {
          drawn.set(change.key, next)
        } else {
          drawn.delete(change.key)
        }
      }
    } else if (event.type === 'workspace') {
      drawn.set(event.key, event.layout)
    } else {
      drawn.delete(event.key)
    }
  }
  return drawn.get(targetKey)
}

function chunksForPty(window: FakeWindow, ptyId: string): string[] {
  const out: string[] = []
  for (const payload of window.webContents.sentOn('pty:data')) {
    if (
      typeof payload === 'object' &&
      payload !== null &&
      'id' in payload &&
      payload.id === ptyId &&
      'data' in payload &&
      typeof payload.data === 'string'
    ) {
      out.push(payload.data)
    }
  }
  return out
}

describe('T1c adversarial: terminal output across a holder move', () => {
  const originalLocalProvider = getLocalPtyProvider()

  beforeEach(() => {
    _resetHiddenRendererPtyDeliveryGateForTest()
    activeRendererPtys.clear()
    visibleRendererPtys.clear()
    rendererVisibilityKnownPtys.clear()
    lastInputAtByPty.clear()
    interactiveOutputCharsByPty.clear()
    ptySizes.clear()
    ptyOwnership.clear()
    ptyIncarnationById.clear()
  })

  afterEach(() => {
    vi.useRealTimers()
    disposePtyIpc()
    disposeActivePtyWindowHolders()
    setLocalPtyProvider(originalLocalProvider)
    setPtyHostBindings({})
    ptyOwnership.clear()
    ptyIncarnationById.clear()
    _resetHiddenRendererPtyDeliveryGateForTest()
    activeRendererPtys.clear()
    visibleRendererPtys.clear()
    rendererVisibilityKnownPtys.clear()
    lastInputAtByPty.clear()
    interactiveOutputCharsByPty.clear()
    ptySizes.clear()
  })

  it('O-1: output before, queued mid-move, during held-input echo, and after move back is never lost or duplicated', async () => {
    const tabWinFake = new FakeWindow()
    const tabWin2Fake = new FakeWindow()
    const { ipc, main, session, fakeProvider } = setupHarness([tabWinFake, tabWin2Fake])
    ipc.emitFrom(main.webContents, 'pty:rendererDispatcherReady')
    ptyOwnership.set('pty-a', HOST)
    ptyOwnership.set('pty-b', HOST)

    const context = testContext()
    const built = build(context, [
      { type: 'createTerminalTab', workspace: WS },
      { type: 'createTerminalTab', workspace: WS }
    ])
    const [a, b] = [built.results[0]!.tabId!, built.results[1]!.tabId!]
    let model: WorkspaceLayoutModel = built.model
    const windowsByKey = new Map<string, FakeWindow>([[MAIN_WINDOW_KEY, main]])
    const fakePool = [tabWinFake, tabWin2Fake]
    const live = new Set<string>([MAIN_WINDOW_KEY])
    let heldInputOnRelease: Record<string, string> = {}

    const ports: WindowOwnershipPorts = {
      windows: {
        isLive: (k) => live.has(k),
        isReady: (k) => live.has(k),
        openWindow: (req) => {
          const fake = fakePool.shift()!
          windowsByKey.set(req.windowKey, fake)
          live.add(req.windowKey)
          return true
        },
        waitUntilReady: async (k) => live.has(k),
        destroyWindow: (k) => {
          live.delete(k)
          windowsByKey.get(k)?.destroy()
        },
        closeWindow: (k) => {
          live.delete(k)
          windowsByKey.get(k)?.destroy()
        },
        focusWindow: () => true,
        requestRelease: async (_k, req) => ({
          transferId: req.transferId,
          heldInput: heldInputOnRelease
        }),
        notifyReleaseAborted: () => {},
        broadcastChanged: () => {},
        sendMoved: () => {},
        sendMoveFailed: () => {},
        getBounds: () => null,
        listRegisteredWindowKeys: () => [...live]
      },
      ptys: {
        movePtyToWindow: (ptyId, to, heldInput) => {
          const target =
            to === MAIN_WINDOW_KEY ? null : (windowsByKey.get(to)?.asDelivery() ?? null)
          return movePtyToWindow(ptyId, target, heldInput ? { heldInput } : undefined)
        },
        bindPtyToWindow: (ptyId, to) => {
          const target =
            to === MAIN_WINDOW_KEY ? null : (windowsByKey.get(to)?.asDelivery() ?? null)
          movePtyToWindow(ptyId, target)
        },
        clearPtyHolder: () => {}
      },
      layout: {
        publishOwnerChange: () => {},
        readWorkspace: (ws) => (ws === WS_ID ? model.workspaces[WS] : undefined),
        hasLayoutPartition: () => true,
        applyInCommit: async (_ws, command, commit, visibility) => {
          const applied = applyLayoutCommand(model, command, { ...context, visibility })
          if (!applied.ok) {
            return { ok: false, code: applied.code }
          }
          model = applied.model
          commit(applied.result, model.workspaces[WS])
          return { ok: true, result: applied.result }
        }
      },
      persistence: { setWindowPayload: () => {}, clearWindowPayload: () => {} },
      catalog: {
        getMembershipInput: () => ({ rows: [wt(WS, REPO)] }),
        getRestoreCatalogSnapshot: () => ({
          registeredProjects: new Set([projectIdentityOf(HOST, REPO)]),
          existingFolderWorkspaces: new Set()
        }),
        hasProject: () => true,
        findWorkspaceRow: () => ({ exists: true, isArchived: false }),
        getMainActiveWorkspace: () => ({ hostId: HOST, workspaceKey: WS }),
        getMainActiveRepoId: () => REPO
      }
    }

    const service = new WindowOwnershipService(ports)
    service.groups.resolveLayoutWorkspace = () => WS_ID
    service.bindPty('pty-a', WS_ID, a)
    service.bindPty('pty-b', WS_ID, b)

    let seqB = 0
    const emitB = (chunk: string) => {
      seqB += chunk.length
      session.acceptPtyDataForRenderer({ id: 'pty-b', data: chunk }, seqB)
    }

    // 1. Pre-move output flushed to main; sibling pty-a stays on main throughout.
    emitB('chunk-1|')
    session.acceptPtyDataForRenderer({ id: 'pty-a', data: 'stay-1|' }, 7)
    session.flushPendingData()

    // 2. Output queued in pendingData right before pop-out; tabWin dispatcher is NOT ready yet.
    emitB('chunk-2-queued|')
    heldInputOnRelease = { 'pty-b': 'echo ok\r' }

    const popped = await service.groups.claimTab(
      { kind: 'tab', hostId: HOST, workspaceKey: WS, tabId: b },
      'new-window',
      { cause: 'user' }
    )
    expect(popped.ok).toBe(true)
    const tabWinKey = popped.ok ? popped.windowKey : ''

    // 3. Output arrives while tabWin's dispatcher is still booting, then dispatcher becomes ready.
    emitB('chunk-3-during-boot|')
    session.flushPendingData()
    expect(chunksForPty(tabWinFake, 'pty-b')).toEqual([])

    ipc.emitFrom(tabWinFake.webContents, 'pty:rendererDispatcherReady')
    session.flushPendingData()

    // 4. Live output in tabWin, then non-interactive queued output right before Move back to main.
    emitB('chunk-4-in-tabwin|')
    session.flushPendingData()
    // Clear recent-input timestamp so the next chunk queues in pendingData instead of interactive fast-path.
    lastInputAtByPty.delete('pty-b')
    emitB('chunk-5-queued-return|')
    heldInputOnRelease = {}

    await service.release(tabWinKey)
    emitB('chunk-6-back-in-main')
    session.acceptPtyDataForRenderer({ id: 'pty-a', data: 'stay-2' }, 13)
    session.flushPendingData()

    const mainB = chunksForPty(main, 'pty-b')
    const tabB = chunksForPty(tabWinFake, 'pty-b')

    expect(mainB[0]).toBe('chunk-1|')
    expect(tabB.join('')).toBe('chunk-2-queued|chunk-3-during-boot|chunk-4-in-tabwin|')
    expect(mainB.slice(1).join('')).toBe('chunk-5-queued-return|chunk-6-back-in-main')
    expect(mainB[0]! + tabB.join('') + mainB.slice(1).join('')).toBe(
      'chunk-1|chunk-2-queued|chunk-3-during-boot|chunk-4-in-tabwin|chunk-5-queued-return|chunk-6-back-in-main'
    )
    expect(chunksForPty(main, 'pty-a').join('')).toBe('stay-1|stay-2')
    expect(chunksForPty(tabWinFake, 'pty-a')).toEqual([])
    expect(fakeProvider.writes).toEqual([{ id: 'pty-b', data: 'echo ok\r' }])
    expect(main.webContents.sentOn('pty:detached')).toEqual([{ id: 'pty-b' }])
    expect(tabWinFake.webContents.sentOn('pty:detached')).toEqual([{ id: 'pty-b' }])
  })
})

describe('T1c adversarial: in-place session writes', () => {
  it('I-1: every stage-2 group transfer command writes a new session without mutating the frozen prior session and projects through WorkspaceLayoutStream', async () => {
    const wsKey = key(3)
    const state: TerminalTopologyCommitContext['state'] = {
      workspaceSession: deepFreeze(fleet()),
      workspaceSessionsByHostId: {},
      ui: getDefaultUIState(),
      sshRemotePtyLeases: []
    }
    const heldLayouts = new Map<WorkspaceSessionPartitionId, PartitionHeldLayout>()
    const context: TerminalTopologyCommitContext = {
      state,
      hostIds: () => [HOST],
      getSession: () => state.workspaceSession,
      markDirty: () => {},
      editorViews: { heldLayouts }
    }

    let writtenListener:
      | ((host: typeof HOST | null, workspaces?: ReadonlySet<string>) => void)
      | null = null
    const stream = new WorkspaceLayoutStream({
      store: () => ({
        getWorkspaceSession: () => state.workspaceSession,
        getWorkspaceSessionHostIds: () => [HOST],
        getHeldLayouts: (hostId) => heldLayouts.get(hostId),
        onWorkspaceSessionWritten: (listener) => {
          writtenListener = listener
          return () => {}
        },
        onWorkspaceSessionOperationEnded: () => () => {}
      }),
      homeHostId: () => HOST,
      liveTitle: () => null
    })

    const shares = new Map<string, WorkspaceShare>([
      ['main', { kind: 'all' }],
      ['tab-window', { kind: 'none' }]
    ])
    const openSub = (windowKey: string) => {
      const events: WorkspaceLayoutStreamEvent[] = []
      const sub = stream.subscribeForWindow({
        windowKey,
        shareOf: () => shares.get(windowKey) ?? { kind: 'none' },
        onEvent: (event) => events.push(event)
      })
      return { events, snapshot: sub.snapshot, sub }
    }
    const mainSub = openSub('main')
    const tabSub = openSub('tab-window')

    const run = async (command: LayoutCommand, onApplied?: (groupId?: string) => void) => {
      const beforeSession = deepFreeze(state.workspaceSession)
      const outcome = commitLayoutCommand([HOST], command, context, {
        onApplied: (result) => onApplied?.(result.groupId)
      })
      expect(outcome.value.ok).toBe(true)
      if (command.type !== 'createEmptyGroup' && command.type !== 'closeEmptyGroup') {
        expect(state.workspaceSession).not.toBe(beforeSession)
      }
      writtenListener?.(HOST, new Set([wsKey]))
      await stream.replyAfterCommit(async () => ({}))
      return outcome.value.ok ? outcome.value.result : undefined
    }

    // Add second terminal + duplicate editor file so we exercise splitGroup, moveTabs, createEmptyGroup, and closeTabs.
    const t2 = (await run({ type: 'createTerminalTab', workspace: wsKey }))!.tabId!
    const g1 = state.workspaceSession.tabGroups![wsKey]![0]!.id

    // 1. splitGroup (pop-out commit): writes a new session and updates both windows' projections.
    let g2 = ''
    await run(
      { type: 'splitGroup', workspace: wsKey, tabId: t2, besideGroupId: g1, direction: 'right' },
      (groupId) => {
        g2 = groupId!
        shares.set('main', { kind: 'groups', groupIds: new Set([g1]) })
        shares.set('tab-window', { kind: 'groups', groupIds: new Set([g2]) })
      }
    )
    expect(replayEvents(mainSub.snapshot, mainSub.events, wsKey)?.tabs.map((t) => t.id)).toEqual([
      't3'
    ])
    expect(replayEvents(tabSub.snapshot, tabSub.events, wsKey)?.tabs.map((t) => t.id)).toEqual([t2])

    // 2. moveTab (S6 cross-owner move into tab window) and closeTabs (S10 fold) each write a new session.
    const tExtra = (await run({ type: 'createTerminalTab', workspace: wsKey }))!.tabId!
    await run({ type: 'moveTab', workspace: wsKey, tabId: tExtra, toGroupId: g2, index: 1 })
    expect(replayEvents(tabSub.snapshot, tabSub.events, wsKey)?.tabs.map((t) => t.id)).toEqual([
      t2,
      tExtra
    ])
    await run({ type: 'closeTabs', workspace: wsKey, tabIds: [tExtra] })
    expect(replayEvents(tabSub.snapshot, tabSub.events, wsKey)?.tabs.map((t) => t.id)).toEqual([t2])

    // 3. createEmptyGroup (S7 inside tab window): writes held layout without mutating frozen session.
    await run(
      {
        type: 'createEmptyGroup',
        workspace: wsKey,
        groupId: 'g-empty',
        split: { besideGroupId: g2, direction: 'down' }
      },
      () => {
        shares.set('tab-window', { kind: 'groups', groupIds: new Set([g2, 'g-empty']) })
      }
    )
    expect(
      replayEvents(tabSub.snapshot, tabSub.events, wsKey)
        ?.groups.map((g) => g.id)
        .sort()
    ).toEqual([g2, 'g-empty'].sort())

    // 4. closeEmptyGroup + moveTabs (move-back commit): writes new session and returns main to all.
    await run({ type: 'closeEmptyGroup', workspace: wsKey, groupId: 'g-empty' }, () => {
      shares.set('tab-window', { kind: 'groups', groupIds: new Set([g2]) })
    })
    await run(
      { type: 'moveTabs', workspace: wsKey, toGroupId: g1, moves: [{ tabId: t2, index: 1 }] },
      () => {
        shares.set('main', { kind: 'all' })
        shares.set('tab-window', { kind: 'none' })
      }
    )
    expect(replayEvents(mainSub.snapshot, mainSub.events, wsKey)?.tabs.map((t) => t.id)).toEqual([
      't3',
      t2
    ])
    expect(replayEvents(tabSub.snapshot, tabSub.events, wsKey)).toBeUndefined()

    // 5. fenceWindowViewRecord does not mutate frozen stored session or record.
    const frozenStored = deepFreeze(state.workspaceSession)
    const frozenRecord = deepFreeze({
      workspaces: [wsKey],
      groups: { [wsKey]: { [g1]: { activeTabId: t2, recentTabIds: [t2] } } }
    })
    const fenced = fenceWindowViewRecord(
      frozenStored,
      frozenRecord,
      HOST,
      MAIN_WINDOW_KEY,
      () => MAIN_WINDOW_KEY,
      true,
      () => ({ kind: 'groups', groupIds: new Set([g1]) })
    )
    expect(fenced?.groups?.[wsKey]?.[g1]?.activeTabId).toBe(t2)

    mainSub.sub.unsubscribe()
    tabSub.sub.unsubscribe()
  })
})

describe('T1c adversarial: share change without a frame', () => {
  function editorSplitStream() {
    const wsKey = key(1)
    let next = 0
    const context = {
      ...testContext(),
      mintId: () => `10000000-0000-4000-8000-${String(++next).padStart(12, '0')}`
    }
    const fileA = { filePath: '/w/a.ts', relativePath: 'a.ts', language: 'typescript' }
    const fileB = { filePath: '/w/b.ts', relativePath: 'b.ts', language: 'typescript' }
    const built = build(context, [
      {
        type: 'openEditorTab',
        workspace: wsKey,
        fileId: fileA.filePath,
        contentType: 'editor',
        file: fileA
      },
      {
        type: 'openEditorTab',
        workspace: wsKey,
        fileId: fileB.filePath,
        contentType: 'editor',
        file: fileB
      }
    ])
    const gA = built.model.workspaces[wsKey]!.groups[0]!.id
    const tabB = built.results[1]!.tabId!
    const split = build(
      context,
      [
        { type: 'splitGroup', workspace: wsKey, tabId: tabB, besideGroupId: gA, direction: 'right' }
      ],
      built.model
    )
    const gB = split.results[0]!.groupId!
    let loaded = loadWorkspaceLayoutWithoutReport(
      HOST,
      saveWorkspaceLayout({ ...emptyLayoutBeside(), layout: split.model }),
      nameBasedLoadContext()
    )
    let session: WorkspaceSessionState = saveWorkspaceLayout(loaded)
    let written: ((host: typeof HOST | null, workspaces?: ReadonlySet<string>) => void) | null =
      null
    const stream = new WorkspaceLayoutStream({
      store: () => ({
        getWorkspaceSession: () => session,
        getWorkspaceSessionHostIds: () => [HOST],
        onWorkspaceSessionWritten: (listener) => {
          written = listener
          return () => {}
        },
        onWorkspaceSessionOperationEnded: () => () => {}
      }),
      homeHostId: () => HOST,
      liveTitle: () => null
    })
    const shares = new Map<string, WorkspaceShare>()
    const open = (windowKey: string) => {
      const events: WorkspaceLayoutStreamEvent[] = []
      const sub = stream.subscribeForWindow({
        windowKey,
        shareOf: () => shares.get(windowKey) ?? { kind: 'none' },
        onEvent: (event) => events.push(event)
      })
      return { events, snapshot: sub.snapshot, sub }
    }
    const keyA = editorFileKey(fileA)
    const keyB = editorFileKey(fileB)
    const writeDraft = async (fileKey: string, content: string) => {
      loaded = {
        ...loaded,
        desktopView: {
          ...loaded.desktopView,
          editorDrafts: {
            ...loaded.desktopView.editorDrafts,
            [wsKey]: {
              ...loaded.desktopView.editorDrafts[wsKey],
              [fileKey]: { dirtyDraftContent: content }
            }
          }
        }
      }
      session = saveWorkspaceLayout(loaded)
      written!(HOST, new Set([wsKey]))
      await stream.replyAfterCommit(async () => ({}))
    }
    return { wsKey, gA, gB, keyA, keyB, shares, open, stream, writeDraft }
  }

  it('S-1: draft-only write after share widens without a layout frame must deliver the newly-owned file draft', async () => {
    const h = editorSplitStream()
    h.shares.set('main', { kind: 'groups', groupIds: new Set([h.gA]) })
    h.shares.set('tab-window', { kind: 'groups', groupIds: new Set([h.gB]) })
    const main = h.open('main')
    const tabWin = h.open('tab-window')

    // Baseline: a draft on main's own file reaches main.
    await h.writeDraft(h.keyA, 'baseline-a')
    expect(
      replayEvents(main.snapshot, main.events, h.wsKey)?.editorDrafts?.[h.keyA]?.dirtyDraftContent
    ).toBe('baseline-a')

    // Share widens back to all without an intervening layout frame or publishOwnerChange.
    h.shares.set('main', { kind: 'all' })
    h.shares.set('tab-window', { kind: 'none' })

    await h.writeDraft(h.keyB, 'edited-b')

    const mainLayout = replayEvents(main.snapshot, main.events, h.wsKey)
    expect(mainLayout?.editorDrafts?.[h.keyB]?.dirtyDraftContent).toBe('edited-b')

    main.sub.unsubscribe()
    tabWin.sub.unsubscribe()
  })

  it('S-2: draft-only write after share narrows without a layout frame must not leak the other window file draft', async () => {
    const h = editorSplitStream()
    h.shares.set('main', { kind: 'all' })
    const main = h.open('main')

    // Share narrows from all -> gA without an intervening layout frame or publishOwnerChange.
    h.shares.set('main', { kind: 'groups', groupIds: new Set([h.gA]) })

    await h.writeDraft(h.keyB, 'secret-in-tab-window')

    const mainLayout = replayEvents(main.snapshot, main.events, h.wsKey)
    expect(mainLayout?.editorDrafts?.[h.keyB]).toBeUndefined()

    main.sub.unsubscribe()
  })

  it('S-3: commitLayoutCommand on a no-op write must not invoke onApplied (which suppresses publishOwnerChange)', () => {
    const wsKey = key(3)
    const state: TerminalTopologyCommitContext['state'] = {
      workspaceSession: fleet(),
      workspaceSessionsByHostId: {},
      ui: getDefaultUIState(),
      sshRemotePtyLeases: []
    }
    const context: TerminalTopologyCommitContext = {
      state,
      hostIds: () => [HOST],
      getSession: () => state.workspaceSession,
      markDirty: () => {},
      editorViews: { heldLayouts: new Map<typeof HOST, PartitionHeldLayout>() }
    }
    const grid: LayoutCommand = {
      type: 'setPaneGrid',
      workspace: wsKey,
      tabId: 't3',
      leafId: leaf(3),
      grid: { cols: 100, rows: 30 }
    }
    expect(commitLayoutCommand([HOST], grid, context).value.ok).toBe(true)

    let onAppliedCalled = false
    const noop = commitLayoutCommand([HOST], grid, context, {
      onApplied: () => {
        onAppliedCalled = true
      }
    })
    // A no-op write emits no writtenWorkspaces / stream frame, so riding its frame via onApplied would drop the share change.
    expect(noop.writtenWorkspaces).toBeUndefined()
    expect(onAppliedCalled).toBe(false)
  })

  it('S-4: popping out the sole group narrows main to an empty groups share and restores cleanly on move back', () => {
    const wsKey = key(1)
    const session: WorkspaceSessionState = {
      activeRepoId: 'repo-1',
      activeWorktreeId: wsKey,
      activeTabId: 't1',
      tabsByWorktree: {},
      terminalLayoutsByTabId: {},
      unifiedTabs: {},
      tabGroups: {},
      tabGroupLayouts: {}
    }
    addTerminal(session, wsKey, 't1', [leaf(1)], { groupId: 'gA' })
    session.tabGroups![wsKey] = [
      { id: 'gA', worktreeId: wsKey, activeTabId: 't1', tabOrder: ['t1'] }
    ]
    session.tabGroupLayouts![wsKey] = { type: 'leaf', groupId: 'gA' }

    const stream = new WorkspaceLayoutStream({
      store: () => ({
        getWorkspaceSession: () => session,
        getWorkspaceSessionHostIds: () => [HOST],
        onWorkspaceSessionWritten: () => () => {},
        onWorkspaceSessionOperationEnded: () => () => {}
      }),
      homeHostId: () => HOST,
      liveTitle: () => null
    })
    const shares = new Map<string, WorkspaceShare>([
      ['observer', { kind: 'all' }],
      ['main', { kind: 'all' }],
      ['tab-window', { kind: 'none' }]
    ])
    const open = (windowKey: string) => {
      const events: WorkspaceLayoutStreamEvent[] = []
      const sub = stream.subscribeForWindow({
        windowKey,
        shareOf: () => shares.get(windowKey) ?? { kind: 'none' },
        onEvent: (event) => events.push(event)
      })
      return { events, snapshot: sub.snapshot, sub }
    }
    const observer = open('observer')
    const main = open('main')
    const tabWin = open('tab-window')

    // Pop out sole group gA: main now holds empty groups share, tab-window holds gA.
    shares.set('main', { kind: 'groups', groupIds: new Set() })
    shares.set('tab-window', { kind: 'groups', groupIds: new Set(['gA']) })
    stream.publishOwnerChange([workspaceIdentityOf(HOST, wsKey)])

    const shared = replayEvents(observer.snapshot, observer.events, wsKey)!
    expect(replayEvents(main.snapshot, main.events, wsKey)).toEqual(
      projectLayoutGroups(shared, new Set())
    )
    expect(replayEvents(main.snapshot, main.events, wsKey)?.groupLayout).toBeUndefined()
    expect(replayEvents(tabWin.snapshot, tabWin.events, wsKey)).toEqual(
      projectLayoutGroups(shared, new Set(['gA']))
    )

    // Move back: main returns to all, tab-window drops to removed.
    shares.set('main', { kind: 'all' })
    shares.set('tab-window', { kind: 'none' })
    stream.publishOwnerChange([workspaceIdentityOf(HOST, wsKey)])

    expect(replayEvents(main.snapshot, main.events, wsKey)).toEqual(shared)
    expect(replayEvents(tabWin.snapshot, tabWin.events, wsKey)).toBeUndefined()

    observer.sub.unsubscribe()
    main.sub.unsubscribe()
    tabWin.sub.unsubscribe()
  })
})
