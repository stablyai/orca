import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Terminal } from '@xterm/headless'
import type { IpcMainInvokeEvent } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf
} from '../../../../shared/window-ownership/window-claims'
import {
  POST_REPLAY_MODE_RESET,
  RESET_GRAPHIC_RENDITION
} from '../../../../shared/terminal/protocol/input-modes/terminal-mode-reset-profiles'
import type { PaneAttachReply } from '../../../../shared/terminal/pty/lifecycle/pane-attach-reply'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { createSeededHeadlessEmulator } from '../../../daemon/sessions/session-handover-state'
import { resolveHistorySeedSegments } from '../../../daemon/history/seed-transfer/terminal-history-seed-segments'
import type { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import {
  getTerminalScrollbackSnapshotPath,
  writeTerminalScrollbackSnapshotSync
} from '../../../pty/scrollback/terminal-scrollback-snapshots'
import {
  closeTestStores,
  createStore,
  testState
} from '../../../persistence/persistence-test-harness'
import type { PtyHistorySeed } from '../../../providers/pty/provider-contract'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import { PtyWindowHolderRegistry } from '../../../ipc/pty/delivery/pty-window-holder'
import type { PtyRendererDelivery } from '../../../ipc/pty/session'
import { attachPaneView } from '../../../ipc/pty/ipc/attach-pane'
import { acknowledgePaintedColdRestore } from '../../../ipc/pty/ipc/painted-cold-restore-ack'
import {
  declarePendingPaneSerializer,
  pendingPtyIdBySerializerGeneration,
  settlePendingPaneSerializer
} from '../../../ipc/pty/pane/serializer-state'
import type { PtySpawnIpcArgs, PtySpawnIpcDeps } from '../../../ipc/pty/ipc/spawn-types'
import { OrcaRuntimeService } from '../../orca-runtime'
import { WindowOwnershipService } from '../../window-ownership/window-ownership'
import { createNoopWindowOwnershipPorts } from '../../window-ownership/window-ownership-validation'
import { committingSpawn } from '../../terminal/layout/bind-first-pane.test-fixture'
import {
  formatParkedHeadlessSeed,
  type PtyHistorySeedOutcome
} from '../../terminal/recovery/parked-terminal-scrollback'

const runPtyIpcSpawnMock: {
  handler: ((args: PtySpawnIpcArgs) => Promise<PtySpawnResult>) | null
} = vi.hoisted(() => ({ handler: null }))

vi.mock('../../../ipc/pty/ipc/spawn-run', () => ({
  runPtyIpcSpawn: async (_deps: unknown, args: PtySpawnIpcArgs): Promise<PtySpawnResult> => {
    if (!runPtyIpcSpawnMock.handler) {
      throw new Error('runPtyIpcSpawn mock handler not installed')
    }
    return runPtyIpcSpawnMock.handler(args)
  }
}))

const REPO_1 = {
  id: 'repo-1',
  path: '/repos/repo-1',
  displayName: 'repo-1',
  badgeColor: 'blue',
  addedAt: 1
}
const REPO_2 = {
  id: 'repo-2',
  path: '/repos/repo-2',
  displayName: 'repo-2',
  badgeColor: 'green',
  addedAt: 2
}
const WS_R1_MAIN = 'repo-1::/repos/repo-1'
const WS_R1_FEAT = 'repo-1::/wt/repo-1/feat-0003'
const WS_R2_MAIN = 'repo-2::/repos/repo-2'
const WS_R2_FEAT = 'repo-2::/wt/repo-2/feat-0001'
const TAB_R1_FEAT = 'd6ae94a7-4aa3-4d13-a140-e2f7859dda9d'
const LEAF_R1_FEAT = '3485c544-8429-4199-ad3b-b9b5c97a8e1c'
const TAB_R2_MAIN = 'b8645de0-8636-4882-a902-b6fa0674f3a2'
const LEAF_R2_MAIN = 'd5e25733-016d-41f2-aa6d-a09c832d2edd'
const TAB_R2_FEAT = 'c332b722-d82f-469e-a2bf-4acc1c2d12ee'
const LEAF_R2_FEAT = 'a05aeb39-02b6-416c-a937-dc2a08c55a15'
const PANE_R1_FEAT = { worktreeId: WS_R1_FEAT, tabId: TAB_R1_FEAT, leafId: LEAF_R1_FEAT }
const PANE_R2_MAIN = { worktreeId: WS_R2_MAIN, tabId: TAB_R2_MAIN, leafId: LEAF_R2_MAIN }

const MARKER = '2026-12-07T10:00:00Z'
const SEED_LINES = 260
const FRESH_PROMPT = 'fresh-shell-prompt$'

const tempDirs: string[] = []
const terminals: Terminal[] = []
const emulators: HeadlessEmulator[] = []

function makeSeededHistory(tag: string): string {
  const lines = Array.from(
    { length: SEED_LINES },
    (_, i) => `${MARKER} [${tag}] line ${String(i).padStart(3, '0')} historical output`
  )
  return `${lines.join('\r\n')}\r\n`
}

function makeFakeWindow(webContentsId: number): {
  window: PtyRendererDelivery
  event: IpcMainInvokeEvent
} {
  const wc = {
    id: webContentsId,
    isDestroyed: () => false,
    send: () => {},
    on: () => {},
    off: () => {},
    once: () => {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements the WebContents/BrowserWindow subset used by PtyWindowHolderRegistry and attachPaneView.
  const window = { isDestroyed: () => false, webContents: wc } as unknown as PtyRendererDelivery
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double supplies sender WebContents for IpcMainInvokeEvent.
  const event = { sender: wc } as unknown as IpcMainInvokeEvent
  return { window, event }
}

function expectAttached(reply: PaneAttachReply<PtySpawnResult>): PtySpawnResult {
  expect(reply.state).toBe('attached')
  if (reply.state !== 'attached') {
    throw new Error(`expected attached reply, got ${reply.state}`)
  }
  return reply.terminal
}

async function attachAndPaint(
  deps: PtySpawnIpcDeps,
  pane: { worktreeId: string; tabId: string; leafId: string },
  event: IpcMainInvokeEvent
): Promise<{ terminal: PtySpawnResult; text: string }> {
  const terminal = expectAttached(
    await attachPaneView(deps, { ...pane, cols: 120, rows: 40 }, event)
  )
  return { terminal, text: await paintToXtermText(terminal) }
}

async function paintToXtermText(attached: PtySpawnResult): Promise<string> {
  const xterm = new Terminal({ cols: 120, rows: 40, scrollback: 5_000, allowProposedApi: true })
  terminals.push(xterm)
  const write = (data: string) => new Promise<void>((resolve) => xterm.write(data, resolve))
  if (attached.snapshot) {
    if (attached.snapshotCols && attached.snapshotRows) {
      xterm.resize(attached.snapshotCols, attached.snapshotRows)
    }
    await write(
      `${RESET_GRAPHIC_RENDITION}\x1b[2J\x1b[3J\x1b[H${attached.snapshot}${POST_REPLAY_MODE_RESET}`
    )
  } else if (attached.coldRestore) {
    if (attached.coldRestore.cols && attached.coldRestore.rows) {
      xterm.resize(attached.coldRestore.cols, attached.coldRestore.rows)
    }
    await write(
      `${RESET_GRAPHIC_RENDITION}${attached.coldRestore.scrollback}${POST_REPLAY_MODE_RESET}`
    )
  }
  const buf = xterm.buffer.normal
  const out: string[] = []
  for (let i = 0; i < buf.length; i += 1) {
    const line = buf.getLine(i)
    if (line) {
      out.push(line.translateToString(true))
    }
  }
  return out.join('\n')
}

function makeWorktreeRow(
  id: string,
  repoId: string,
  path: string,
  isMainWorktree: boolean,
  index: number
) {
  return {
    id,
    repoId,
    path,
    isMainWorktree,
    hostId: 'local' as const,
    head: '0000000000000000000000000000000000000000',
    branch: isMainWorktree ? 'main' : `feat-${index}`,
    isBare: false,
    displayName: id,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: index,
    lastActivityAt: 0
  }
}

type ProviderMode =
  | 'seeded'
  | 'declined-with-prompt'
  | 'degraded-local-in-process'
  | 'authoritative-reattach'

function attachRuntimeAndPorts(
  store: ReturnType<typeof createStore>,
  options: { mode?: ProviderMode } = {}
) {
  const mode: ProviderMode = options.mode ?? 'seeded'
  const mainWin = makeFakeWindow(101)
  const wsWin = makeFakeWindow(202)
  const projWin = makeFakeWindow(303)
  const windowByKey = new Map<string, PtyRendererDelivery>([[MAIN_WINDOW_KEY, mainWin.window]])
  const ptyWindowHolders = new PtyWindowHolderRegistry(mainWin.window)
  ptyWindowHolders.registerWindow(wsWin.window)
  ptyWindowHolders.registerWindow(projWin.window)

  const rows = [
    makeWorktreeRow(WS_R1_MAIN, REPO_1.id, REPO_1.path, true, 0),
    makeWorktreeRow(WS_R1_FEAT, REPO_1.id, '/wt/repo-1/feat-0003', false, 1),
    makeWorktreeRow(WS_R2_MAIN, REPO_2.id, REPO_2.path, true, 2),
    makeWorktreeRow(WS_R2_FEAT, REPO_2.id, '/wt/repo-2/feat-0001', false, 3)
  ]
  const basePorts = createNoopWindowOwnershipPorts()
  const ownership = new WindowOwnershipService({
    ...basePorts,
    windows: {
      ...basePorts.windows,
      isLive: (k) => windowByKey.has(k),
      isReady: (k) => windowByKey.has(k),
      openWindow: ({ windowKey, kind }) => {
        windowByKey.set(windowKey, kind === 'project' ? projWin.window : wsWin.window)
        return true
      },
      waitUntilReady: async (k) => windowByKey.has(k),
      listRegisteredWindowKeys: () => [...windowByKey.keys()]
    },
    ptys: {
      ...basePorts.ptys,
      bindPtyToWindow: (ptyId, key) => {
        const target = windowByKey.get(key)
        if (target) {
          ptyWindowHolders.movePty(ptyId, target, () => {})
        }
      },
      movePtyToWindow: (ptyId, key) => {
        const target = windowByKey.get(key)
        return target ? ptyWindowHolders.movePty(ptyId, target, () => {}) : false
      }
    },
    catalog: {
      ...basePorts.catalog,
      getMembershipInput: () => ({ rows }),
      hasProject: (_h, repoId) => repoId === REPO_1.id || repoId === REPO_2.id,
      findWorkspaceRow: (_h, key) => ({
        exists: rows.some((r) => r.id === key),
        isArchived: false
      })
    }
  })

  const runtime = new OrcaRuntimeService(store)
  Object.assign(runtime, { windowOwnership: ownership })
  const worktreeMap = new Map(
    rows.map((r) => [
      r.id,
      {
        id: r.id,
        repoId: r.repoId,
        path: r.path,
        connectionId: null,
        repo: r.repoId === REPO_1.id ? REPO_1 : REPO_2,
        folderWorkspace: null
      }
    ])
  )
  const resolveWs = async (selector: string) => {
    const id = selector.startsWith('id:') ? selector.slice(3) : selector
    const found = worktreeMap.get(id)
    if (!found) {
      throw new Error(`Unknown workspace: ${selector}`)
    }
    return found
  }
  Object.assign(runtime, {
    resolveWorkspaceSelector: resolveWs,
    resolveTerminalWorkspaceLaunchScope: resolveWs,
    getResolvedWorktreeMap: async () => worktreeMap
  })

  let minted = 0
  const liveEmulators = new Map<string, { emulator: HeadlessEmulator; seq: number }>()
  const spawn = vi.fn(
    async (args: {
      worktreeId?: string
      tabId?: string
      leafId?: string
      cols: number
      rows: number
      isNewSession?: boolean
      historySeed?: PtyHistorySeed
      onHistorySeeded?: (outcome: PtyHistorySeedOutcome) => void
    }): Promise<PtySpawnResult> => {
      const id = `pty-${++minted}`
      if (mode === 'degraded-local-in-process' && args.historySeed) {
        runtime.seedHeadlessTerminal(id, formatParkedHeadlessSeed(args.historySeed), {
          cols: args.historySeed.cols,
          rows: args.historySeed.rows
        })
      }
      if (args.worktreeId && args.tabId && args.leafId) {
        await store.persistPtyBinding({
          worktreeId: args.worktreeId,
          tabId: args.tabId,
          leafId: args.leafId,
          ptyId: id,
          mayCreate: false
        })
        ownership.bindPty(id, workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, args.worktreeId))
      }
      if (mode === 'seeded') {
        const segments = resolveHistorySeedSegments(
          null,
          { isNewSession: args.isNewSession ?? true, historySeed: args.historySeed },
          true,
          args.rows
        )
        const seeded = createSeededHeadlessEmulator({
          cols: args.cols,
          rows: args.rows,
          recreateOptions: {},
          ...(segments ? { historySeedChunks: segments } : {}),
          ...(process.platform !== 'win32' && segments ? { historySeedAfterContent: true } : {})
        })
        seeded.emulator.writeSync(FRESH_PROMPT)
        emulators.push(seeded.emulator)
        liveEmulators.set(id, { emulator: seeded.emulator, seq: 100 })
        if (args.historySeed) {
          args.onHistorySeeded?.({
            seeded: Boolean(seeded.historySeeded),
            hasAuthoritativeHistory: false
          })
        }
        return { id, ...(seeded.historySeeded ? { historySeeded: true as const } : {}) }
      }
      if (mode === 'declined-with-prompt' || mode === 'authoritative-reattach') {
        const emu = createSeededHeadlessEmulator({
          cols: args.cols,
          rows: args.rows,
          recreateOptions: {}
        })
        emu.emulator.writeSync(
          mode === 'authoritative-reattach'
            ? `EXISTING_AUTHORITATIVE_OUTPUT\r\n${FRESH_PROMPT}`
            : FRESH_PROMPT
        )
        emulators.push(emu.emulator)
        liveEmulators.set(id, {
          emulator: emu.emulator,
          seq: mode === 'authoritative-reattach' ? 77 : 42
        })
        if (args.historySeed) {
          args.onHistorySeeded?.({
            seeded: false,
            hasAuthoritativeHistory: mode === 'authoritative-reattach'
          })
        }
        return mode === 'authoritative-reattach' ? { id, isReattach: true } : { id }
      }
      runtime.onPtyData(id, FRESH_PROMPT, Date.now(), FRESH_PROMPT.length)
      if (args.historySeed) {
        args.onHistorySeeded?.({ seeded: false, hasAuthoritativeHistory: false })
      }
      return { id }
    }
  )

  runtime.setPtyController({
    spawn: committingSpawn(runtime, spawn),
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null
  })

  runPtyIpcSpawnMock.handler = async (args: PtySpawnIpcArgs): Promise<PtySpawnResult> => {
    const ptyId = args.sessionId!
    const live = liveEmulators.get(ptyId)
    if (!live) {
      return { id: ptyId, isReattach: true }
    }
    const snap = live.emulator.getSnapshot()
    return {
      id: ptyId,
      isReattach: true,
      snapshot: snap.snapshotAnsi,
      snapshotCols: snap.cols,
      snapshotRows: snap.rows,
      snapshotSeq: live.seq
    }
  }

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attachPaneView only reads these four fields on PtySpawnIpcDeps.
  const attachDeps = {
    getLocalPtyStartupPromise: () => undefined,
    transitionSpawnHiddenRendererPtyDeliveryState: () => {},
    ptyWindowHolders,
    runtime
  } as unknown as PtySpawnIpcDeps

  return { runtime, ownership, ptyWindowHolders, mainWin, wsWin, projWin, attachDeps }
}

function makeHarness(options: { mode?: ProviderMode } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'orca-parked-history-'))
  tempDirs.push(dir)
  testState.dir = dir
  const store = createStore()
  const snapshotRoot = join(store.getProfileStorageDirectory(), 'terminal-scrollback')

  const r1FeatHistory = makeSeededHistory('r1-feat')
  const r2MainHistory = makeSeededHistory('r2-main')
  const r2FeatHistory = makeSeededHistory('r2-feat')
  const r2MainRef = writeTerminalScrollbackSnapshotSync({
    tabId: TAB_R2_MAIN,
    leafId: LEAF_R2_MAIN,
    buffer: r2MainHistory,
    storage: { snapshotRoot }
  })
  if (!r2MainRef) {
    throw new Error('Failed to write test scrollback snapshot')
  }
  const r2MainFilePath = getTerminalScrollbackSnapshotPath(r2MainRef, { snapshotRoot })
  if (!r2MainFilePath) {
    throw new Error('Failed to resolve test scrollback snapshot path')
  }

  const mkTab = (id: string, worktreeId: string) => ({
    id,
    ptyId: null,
    worktreeId,
    title: 'T1',
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 100
  })
  const mkLeaf = (leafId: string, scrollbackRef?: string) => ({
    root: { type: 'leaf' as const, leafId },
    activeLeafId: leafId,
    expandedLeafId: null,
    ptyIdsByLeafId: {},
    ...(scrollbackRef ? { scrollbackRefsByLeafId: { [leafId]: scrollbackRef } } : {})
  })
  const initialSession: WorkspaceSessionState = {
    activeRepoId: REPO_1.id,
    activeWorktreeId: WS_R1_MAIN,
    activeTabId: null,
    tabsByWorktree: {
      [WS_R1_MAIN]: [],
      [WS_R1_FEAT]: [mkTab(TAB_R1_FEAT, WS_R1_FEAT)],
      [WS_R2_MAIN]: [mkTab(TAB_R2_MAIN, WS_R2_MAIN)],
      [WS_R2_FEAT]: [mkTab(TAB_R2_FEAT, WS_R2_FEAT)]
    },
    terminalLayoutsByTabId: {
      [TAB_R1_FEAT]: mkLeaf(LEAF_R1_FEAT),
      [TAB_R2_MAIN]: mkLeaf(LEAF_R2_MAIN, r2MainRef),
      [TAB_R2_FEAT]: mkLeaf(LEAF_R2_FEAT)
    },
    localOnlyScrollbackByTabId: {
      [TAB_R1_FEAT]: { [LEAF_R1_FEAT]: r1FeatHistory },
      [TAB_R2_FEAT]: { [LEAF_R2_FEAT]: r2FeatHistory }
    }
  }
  store.addRepo(REPO_1)
  store.addRepo(REPO_2)
  store.setWorkspaceSession(initialSession)

  return {
    dir,
    snapshotRoot,
    store,
    r2MainRef,
    r2MainFilePath,
    r1FeatHistory,
    r2FeatHistory,
    ...attachRuntimeAndPorts(store, options)
  }
}

afterEach(async () => {
  runPtyIpcSpawnMock.handler = null
  for (const t of terminals.splice(0)) {
    t.dispose()
  }
  for (const e of emulators.splice(0)) {
    e.dispose()
  }
  await closeTestStores()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('parked terminal history activation (multiwindow)', () => {
  it('restores parked history before new output in main window without moving and after workspace/project transfers', async () => {
    const h = makeHarness()

    // (a) Main window without moving (localOnlyScrollbackByTabId).
    const startedMain = await h.runtime.ensureRestoredPaneStarted(PANE_R1_FEAT)
    const mainPtyId = startedMain!.id
    h.store.setWorkspaceSession({ ...h.store.getWorkspaceSession() })
    expect(
      h.store.getWorkspaceSession().localOnlyScrollbackByTabId?.[TAB_R1_FEAT]?.[LEAF_R1_FEAT]
    ).toBe(h.r1FeatHistory)

    const { text: mainText } = await attachAndPaint(h.attachDeps, PANE_R1_FEAT, h.mainWin.event)
    expect(mainText.split(MARKER).length - 1).toBe(SEED_LINES)
    expect(mainText.lastIndexOf(MARKER)).toBeLessThan(mainText.indexOf(FRESH_PROMPT))

    // Finding 5: pre-parse cold ack, stale generation, and wrong window cannot retire; only current post-parse generation from the holding window retires.
    const mainPaneKey = makePaneKey(TAB_R1_FEAT, LEAF_R1_FEAT)
    const gen = declarePendingPaneSerializer(mainPaneKey, h.mainWin.event.sender)
    pendingPtyIdBySerializerGeneration.set(gen, mainPtyId)
    acknowledgePaintedColdRestore({ id: mainPtyId, pane: PANE_R1_FEAT }, (p, id) =>
      h.runtime.isRestoredPaneBoundTo(p, id)
    )
    expect(
      h.store.getWorkspaceSession().localOnlyScrollbackByTabId?.[TAB_R1_FEAT]?.[LEAF_R1_FEAT]
    ).toBe(h.r1FeatHistory)
    expect(settlePendingPaneSerializer(mainPaneKey, gen - 1)).toBe(false)
    expect(
      h.runtime.confirmParkedScrollbackDelivered(mainPaneKey, mainPtyId, h.wsWin.event.sender.id)
    ).toBe(false)
    expect(settlePendingPaneSerializer(mainPaneKey, gen)).toBe(true)
    expect(
      h.runtime.confirmParkedScrollbackDelivered(mainPaneKey, mainPtyId, h.mainWin.event.sender.id)
    ).toBe(true)
    expect(h.store.getWorkspaceSession().localOnlyScrollbackByTabId?.[TAB_R1_FEAT]).toBeUndefined()

    // (b) Move project repo-2 (on-disk snapshot file) to its own window; wrong-window attach is refused without consuming.
    const claim = await h.ownership.claim(
      { kind: 'project', hostId: LOCAL_EXECUTION_HOST_ID, repoId: REPO_2.id },
      'new-window',
      { cause: 'user', select: true }
    )
    expect(claim.ok).toBe(true)
    const startedProj = await h.runtime.ensureRestoredPaneStarted(PANE_R2_MAIN)
    const projPtyId = startedProj!.id

    expect(
      await attachPaneView(h.attachDeps, { ...PANE_R2_MAIN, cols: 120, rows: 40 }, h.mainWin.event)
    ).toEqual({ state: 'unknown' })
    h.store.setWorkspaceSession({ ...h.store.getWorkspaceSession() })
    expect(
      h.store.getWorkspaceSession().terminalLayoutsByTabId[TAB_R2_MAIN]?.scrollbackRefsByLeafId?.[
        LEAF_R2_MAIN
      ]
    ).toBe(h.r2MainRef)
    expect(existsSync(h.r2MainFilePath)).toBe(true)

    const { text: projText } = await attachAndPaint(h.attachDeps, PANE_R2_MAIN, h.projWin.event)
    expect(projText.split(MARKER).length - 1).toBe(SEED_LINES)
    expect(projText.lastIndexOf(MARKER)).toBeLessThan(projText.indexOf(FRESH_PROMPT))

    expect(
      h.runtime.confirmParkedScrollbackDelivered(
        makePaneKey(TAB_R2_MAIN, LEAF_R2_MAIN),
        projPtyId,
        h.projWin.event.sender.id
      )
    ).toBe(true)
    expect(
      h.store.getWorkspaceSession().terminalLayoutsByTabId[TAB_R2_MAIN]?.scrollbackRefsByLeafId
    ).toBeUndefined()
    await vi.waitFor(() => expect(existsSync(h.r2MainFilePath)).toBe(false))
    expect(
      h.store.getWorkspaceSession().localOnlyScrollbackByTabId?.[TAB_R2_FEAT]?.[LEAF_R2_FEAT]
    ).toBe(h.r2FeatHistory)
  })

  it('survives store flush and restart between bind and paint on an unseeded file-backed pane (finding 1)', async () => {
    const h = makeHarness({ mode: 'declined-with-prompt' })
    const started = await h.runtime.ensureRestoredPaneStarted(PANE_R2_MAIN)
    const boundPtyId = started!.id
    h.store.setWorkspaceSession({ ...h.store.getWorkspaceSession() })
    await h.store.flush()
    await closeTestStores()

    testState.dir = h.dir
    const reopenedStore = createStore()
    const paneKey = makePaneKey(TAB_R2_MAIN, LEAF_R2_MAIN)
    expect(
      reopenedStore.getWorkspaceSession().terminalLayoutsByTabId[TAB_R2_MAIN]
        ?.scrollbackRefsByLeafId?.[LEAF_R2_MAIN]
    ).toBe(h.r2MainRef)
    expect(
      reopenedStore.getWorkspaceSession().pendingParkedScrollbackByPaneKey?.[paneKey]?.ptyId
    ).toBe(boundPtyId)
    expect(existsSync(h.r2MainFilePath)).toBe(true)

    // Reattach to the already-bound PTY after restart and verify history delivers and retires on confirm.
    const reopened = attachRuntimeAndPorts(reopenedStore, { mode: 'declined-with-prompt' })
    reopened.runtime.registerPty(boundPtyId, WS_R2_MAIN, null, {
      tabId: TAB_R2_MAIN,
      leafId: LEAF_R2_MAIN
    })
    runPtyIpcSpawnMock.handler = async () => ({ id: boundPtyId, isReattach: true })

    const { text: restartText } = await attachAndPaint(
      reopened.attachDeps,
      PANE_R2_MAIN,
      reopened.mainWin.event
    )
    expect(restartText.split(MARKER).length - 1).toBe(SEED_LINES)
    expect(
      reopened.runtime.confirmParkedScrollbackDelivered(
        paneKey,
        boundPtyId,
        reopened.mainWin.event.sender.id
      )
    ).toBe(true)
    expect(
      reopenedStore.getWorkspaceSession().pendingParkedScrollbackByPaneKey?.[paneKey]
    ).toBeUndefined()
    await vi.waitFor(() => expect(existsSync(h.r2MainFilePath)).toBe(false))
  })

  it('preserves prompt/seq on declined fresh seed, uses pre-seeded model for degraded local PTY, and leaves authoritative reattach untouched (finding 2)', async () => {
    const declined = makeHarness({ mode: 'declined-with-prompt' })
    await declined.runtime.ensureRestoredPaneStarted(PANE_R2_MAIN)
    const { terminal: declinedTerminal, text: declinedText } = await attachAndPaint(
      declined.attachDeps,
      PANE_R2_MAIN,
      declined.mainWin.event
    )
    expect(declinedTerminal.snapshotSeq).toBe(42)
    expect(declinedTerminal.coldRestore).toBeUndefined()
    expect(declinedText.split(MARKER).length - 1).toBe(SEED_LINES)
    expect(declinedText.lastIndexOf(MARKER)).toBeLessThan(declinedText.indexOf(FRESH_PROMPT))

    const degraded = makeHarness({ mode: 'degraded-local-in-process' })
    await degraded.runtime.ensureRestoredPaneStarted(PANE_R1_FEAT)
    const { terminal: degradedTerminal, text: degradedText } = await attachAndPaint(
      degraded.attachDeps,
      PANE_R1_FEAT,
      degraded.mainWin.event
    )
    expect(degradedTerminal.snapshot).toBeTruthy()
    expect(degradedText.split(MARKER).length - 1).toBe(SEED_LINES)
    expect(degradedText.lastIndexOf(MARKER)).toBeLessThan(degradedText.indexOf(FRESH_PROMPT))

    const auth = makeHarness({ mode: 'authoritative-reattach' })
    await auth.runtime.ensureRestoredPaneStarted(PANE_R1_FEAT)
    const { terminal: authTerminal, text: authText } = await attachAndPaint(
      auth.attachDeps,
      PANE_R1_FEAT,
      auth.mainWin.event
    )
    expect(authTerminal.snapshotSeq).toBe(77)
    expect(authText).toContain('EXISTING_AUTHORITATIVE_OUTPUT')
    expect(authText.split(MARKER).length - 1).toBe(0)
  })

  it('releases durable metadata on remote/mobile snapshot delivery for seeded sessions without a local window (finding 3)', async () => {
    const h = makeHarness({ mode: 'seeded' })
    const started = await h.runtime.ensureRestoredPaneStarted({
      worktreeId: WS_R2_MAIN,
      tabId: TAB_R2_MAIN,
      leafId: LEAF_R2_MAIN
    })
    const ptyId = started!.id
    const paneKey = makePaneKey(TAB_R2_MAIN, LEAF_R2_MAIN)
    expect(h.store.getWorkspaceSession().pendingParkedScrollbackByPaneKey?.[paneKey]).toMatchObject(
      {
        ptyId,
        providerSeeded: true
      }
    )

    expect(h.runtime.confirmParkedScrollbackDeliveredRemotely(ptyId)).toBe(true)
    expect(
      h.store.getWorkspaceSession().pendingParkedScrollbackByPaneKey?.[paneKey]
    ).toBeUndefined()
    expect(
      h.store.getWorkspaceSession().terminalLayoutsByTabId[TAB_R2_MAIN]?.scrollbackRefsByLeafId
    ).toBeUndefined()
    await vi.waitFor(() => expect(existsSync(h.r2MainFilePath)).toBe(false))
  })

  it('protects the snapshot ref before I/O and preserves it across saves and settle on transient read failure (finding 4)', async () => {
    const h = makeHarness({ mode: 'declined-with-prompt' })
    const readSpy = vi
      .spyOn(h.store, 'readTerminalScrollbackSnapshotAsync')
      .mockResolvedValueOnce(null)

    const started = await h.runtime.ensureRestoredPaneStarted({
      worktreeId: WS_R2_MAIN,
      tabId: TAB_R2_MAIN,
      leafId: LEAF_R2_MAIN
    })
    const ptyId = started!.id
    expect(readSpy).toHaveBeenCalledTimes(1)

    h.store.setWorkspaceSession({ ...h.store.getWorkspaceSession() })
    const paneKey = makePaneKey(TAB_R2_MAIN, LEAF_R2_MAIN)
    expect(
      h.store.getWorkspaceSession().pendingParkedScrollbackByPaneKey?.[paneKey]?.readFailed
    ).toBe(true)
    expect(
      h.store.getWorkspaceSession().terminalLayoutsByTabId[TAB_R2_MAIN]?.scrollbackRefsByLeafId?.[
        LEAF_R2_MAIN
      ]
    ).toBe(h.r2MainRef)
    expect(existsSync(h.r2MainFilePath)).toBe(true)

    await attachPaneView(
      h.attachDeps,
      { worktreeId: WS_R2_MAIN, tabId: TAB_R2_MAIN, leafId: LEAF_R2_MAIN, cols: 120, rows: 40 },
      h.mainWin.event
    )
    expect(
      h.runtime.confirmParkedScrollbackDelivered(paneKey, ptyId, h.mainWin.event.sender.id)
    ).toBe(false)
    expect(
      h.store.getWorkspaceSession().terminalLayoutsByTabId[TAB_R2_MAIN]?.scrollbackRefsByLeafId?.[
        LEAF_R2_MAIN
      ]
    ).toBe(h.r2MainRef)
    expect(existsSync(h.r2MainFilePath)).toBe(true)
  })

  it('keeps parked state across unconfirmed exit and preserves dormant split sibling leaves', async () => {
    const h = makeHarness({ mode: 'seeded' })
    const siblingLeafId = '8f39246c-5ea8-41d5-9382-7f0518bb109b'
    const siblingRef = writeTerminalScrollbackSnapshotSync({
      tabId: TAB_R2_MAIN,
      leafId: siblingLeafId,
      buffer: makeSeededHistory('r2-main-sibling'),
      storage: { snapshotRoot: h.snapshotRoot }
    })
    if (!siblingRef) {
      throw new Error('Failed to write sibling snapshot')
    }
    const siblingFilePath = getTerminalScrollbackSnapshotPath(siblingRef, {
      snapshotRoot: h.snapshotRoot
    })
    if (!siblingFilePath) {
      throw new Error('Failed to resolve sibling path')
    }

    const current = h.store.getWorkspaceSession()
    h.store.setWorkspaceSession({
      ...current,
      terminalLayoutsByTabId: {
        ...current.terminalLayoutsByTabId,
        [TAB_R2_MAIN]: {
          root: {
            type: 'split',
            direction: 'vertical',
            ratio: 0.5,
            first: { type: 'leaf', leafId: LEAF_R2_MAIN },
            second: { type: 'leaf', leafId: siblingLeafId }
          },
          activeLeafId: LEAF_R2_MAIN,
          expandedLeafId: null,
          ptyIdsByLeafId: {},
          scrollbackRefsByLeafId: { [LEAF_R2_MAIN]: h.r2MainRef, [siblingLeafId]: siblingRef }
        }
      }
    })

    const first = await h.runtime.ensureRestoredPaneStarted({
      worktreeId: WS_R2_MAIN,
      tabId: TAB_R2_MAIN,
      leafId: LEAF_R2_MAIN
    })
    await h.runtime.onPtyExit(first!.id, 1)
    h.store.setWorkspaceSession({ ...h.store.getWorkspaceSession() })
    await h.store.retirePtyBinding({
      worktreeId: WS_R2_MAIN,
      tabId: TAB_R2_MAIN,
      leafId: LEAF_R2_MAIN,
      ptyId: first!.id
    })
    h.store.setWorkspaceSession({ ...h.store.getWorkspaceSession() })
    expect(
      h.store.getWorkspaceSession().terminalLayoutsByTabId[TAB_R2_MAIN]?.scrollbackRefsByLeafId
    ).toEqual({ [LEAF_R2_MAIN]: h.r2MainRef, [siblingLeafId]: siblingRef })
    expect(existsSync(h.r2MainFilePath)).toBe(true)

    const retry = await h.runtime.ensureRestoredPaneStarted({
      worktreeId: WS_R2_MAIN,
      tabId: TAB_R2_MAIN,
      leafId: LEAF_R2_MAIN
    })
    await attachPaneView(
      h.attachDeps,
      { worktreeId: WS_R2_MAIN, tabId: TAB_R2_MAIN, leafId: LEAF_R2_MAIN, cols: 120, rows: 40 },
      h.mainWin.event
    )
    expect(
      h.runtime.confirmParkedScrollbackDelivered(
        makePaneKey(TAB_R2_MAIN, LEAF_R2_MAIN),
        retry!.id,
        h.mainWin.event.sender.id
      )
    ).toBe(true)
    expect(
      h.store.getWorkspaceSession().terminalLayoutsByTabId[TAB_R2_MAIN]?.scrollbackRefsByLeafId
    ).toEqual({ [siblingLeafId]: siblingRef })
    expect(existsSync(siblingFilePath)).toBe(true)

    await h.runtime.ensureRestoredPaneStarted({
      worktreeId: WS_R2_MAIN,
      tabId: TAB_R2_MAIN,
      leafId: siblingLeafId
    })
    const { text: siblingText } = await attachAndPaint(
      h.attachDeps,
      { worktreeId: WS_R2_MAIN, tabId: TAB_R2_MAIN, leafId: siblingLeafId },
      h.mainWin.event
    )
    expect(siblingText.split(MARKER).length - 1).toBe(SEED_LINES)
    expect(siblingText).toContain('[r2-main-sibling] line 259')
    expect(siblingText.lastIndexOf(MARKER)).toBeLessThan(siblingText.indexOf(FRESH_PROMPT))
  })
})
