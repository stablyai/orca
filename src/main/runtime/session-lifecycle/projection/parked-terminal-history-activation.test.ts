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
import { buildFreshShellViewportSequence } from '../../../../shared/terminal/viewport/terminal-fresh-shell-viewport'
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
import type { PtySpawnIpcArgs, PtySpawnIpcDeps } from '../../../ipc/pty/ipc/spawn-types'
import { OrcaRuntimeService } from '../../orca-runtime'
import { WindowOwnershipService } from '../../window-ownership/window-ownership'
import { createNoopWindowOwnershipPorts } from '../../window-ownership/window-ownership-validation'
import { committingSpawn } from '../../terminal/layout/bind-first-pane.test-fixture'

const runPtyIpcSpawnMock: {
  handler: ((args: PtySpawnIpcArgs) => Promise<PtySpawnResult>) | null
} = vi.hoisted(() => ({
  handler: null
}))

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

const MARKER = '2026-12-07T10:00:00Z'
const SEED_LINES = 260
const FRESH_SHELL_PROMPT = 'fresh-shell-prompt$'

function makeSeededHistory(tag: string): string {
  const body = Array.from(
    { length: SEED_LINES },
    (_, i) => `${MARKER} [${tag}] line ${String(i).padStart(3, '0')} historical output`
  ).join('\r\n')
  return `${body}\r\n`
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
  const win = { isDestroyed: () => false, webContents: wc } as unknown as PtyRendererDelivery
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double supplies sender WebContents for IpcMainInvokeEvent.
  const event = { sender: wc } as unknown as IpcMainInvokeEvent
  return { window: win, event }
}

function writeTerminal(terminal: Terminal, data: string): Promise<void> {
  return new Promise((resolve) => terminal.write(data, resolve))
}

function readNormalBufferLines(terminal: Terminal): string[] {
  const buffer = terminal.buffer.normal
  const lines: string[] = []
  for (let i = 0; i < buffer.length; i += 1) {
    const line = buffer.getLine(i)
    if (line) {
      lines.push(line.translateToString(true))
    }
  }
  return lines
}

async function paintAttachPayloadAndLiveOutput(
  terminal: Terminal,
  attached: PtySpawnResult,
  liveAfterAttach: string
): Promise<void> {
  if (attached.snapshot) {
    if (attached.snapshotCols && attached.snapshotRows) {
      terminal.resize(attached.snapshotCols, attached.snapshotRows)
    }
    await writeTerminal(
      terminal,
      `${RESET_GRAPHIC_RENDITION}\x1b[2J\x1b[3J\x1b[H${attached.snapshot}${POST_REPLAY_MODE_RESET}`
    )
  } else if (attached.coldRestore) {
    await writeTerminal(terminal, `${RESET_GRAPHIC_RENDITION}\x1b[2J\x1b[H`)
    if (attached.coldRestore.cols && attached.coldRestore.rows) {
      terminal.resize(attached.coldRestore.cols, attached.coldRestore.rows)
    }
    await writeTerminal(
      terminal,
      `${RESET_GRAPHIC_RENDITION}${attached.coldRestore.scrollback}${POST_REPLAY_MODE_RESET}`
    )
    const position =
      attached.coldRestore.shellPositionAnsi ??
      buildFreshShellViewportSequence(terminal.rows, process.platform === 'win32')
    await writeTerminal(terminal, position)
  }
  if (liveAfterAttach) {
    await writeTerminal(terminal, liveAfterAttach)
  }
}

const tempDirs: string[] = []
const terminals: Terminal[] = []
const emulators: HeadlessEmulator[] = []

function makeHarness(options: { providerSupportsHistorySeed?: boolean } = {}) {
  const providerSupportsHistorySeed = options.providerSupportsHistorySeed ?? true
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

  const initialSession: WorkspaceSessionState = {
    activeRepoId: REPO_1.id,
    activeWorktreeId: WS_R1_MAIN,
    activeTabId: null,
    tabsByWorktree: {
      [WS_R1_MAIN]: [],
      [WS_R1_FEAT]: [
        {
          id: TAB_R1_FEAT,
          ptyId: null,
          worktreeId: WS_R1_FEAT,
          title: 'Terminal 1',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 100
        }
      ],
      [WS_R2_MAIN]: [
        {
          id: TAB_R2_MAIN,
          ptyId: null,
          worktreeId: WS_R2_MAIN,
          title: 'Terminal 1',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 100
        }
      ],
      [WS_R2_FEAT]: [
        {
          id: TAB_R2_FEAT,
          ptyId: null,
          worktreeId: WS_R2_FEAT,
          title: 'Terminal 1',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 100
        }
      ]
    },
    terminalLayoutsByTabId: {
      [TAB_R1_FEAT]: {
        root: { type: 'leaf', leafId: LEAF_R1_FEAT },
        activeLeafId: LEAF_R1_FEAT,
        expandedLeafId: null,
        ptyIdsByLeafId: {}
      },
      [TAB_R2_MAIN]: {
        root: { type: 'leaf', leafId: LEAF_R2_MAIN },
        activeLeafId: LEAF_R2_MAIN,
        expandedLeafId: null,
        ptyIdsByLeafId: {},
        scrollbackRefsByLeafId: { [LEAF_R2_MAIN]: r2MainRef }
      },
      [TAB_R2_FEAT]: {
        root: { type: 'leaf', leafId: LEAF_R2_FEAT },
        activeLeafId: LEAF_R2_FEAT,
        expandedLeafId: null,
        ptyIdsByLeafId: {}
      }
    },
    localOnlyScrollbackByTabId: {
      [TAB_R1_FEAT]: { [LEAF_R1_FEAT]: r1FeatHistory },
      [TAB_R2_FEAT]: { [LEAF_R2_FEAT]: r2FeatHistory }
    }
  }

  store.addRepo(REPO_1)
  store.addRepo(REPO_2)
  store.setWorkspaceSession(initialSession)

  const mainWin = makeFakeWindow(101)
  const wsWin = makeFakeWindow(202)
  const projWin = makeFakeWindow(303)
  const windowByKey = new Map<string, PtyRendererDelivery>([[MAIN_WINDOW_KEY, mainWin.window]])
  const ptyWindowHolders = new PtyWindowHolderRegistry(mainWin.window)
  ptyWindowHolders.registerWindow(wsWin.window)
  ptyWindowHolders.registerWindow(projWin.window)

  const basePorts = createNoopWindowOwnershipPorts()
  const ownership = new WindowOwnershipService({
    ...basePorts,
    windows: {
      ...basePorts.windows,
      isLive: (key) => windowByKey.has(key),
      isReady: (key) => windowByKey.has(key),
      openWindow: ({ windowKey, kind }) => {
        windowByKey.set(windowKey, kind === 'project' ? projWin.window : wsWin.window)
        return true
      },
      waitUntilReady: async (windowKey) => windowByKey.has(windowKey),
      listRegisteredWindowKeys: () => [...windowByKey.keys()]
    },
    ptys: {
      ...basePorts.ptys,
      bindPtyToWindow: (ptyId, windowKey) => {
        const target = windowByKey.get(windowKey)
        if (target) {
          ptyWindowHolders.movePty(ptyId, target, () => {})
        }
      },
      movePtyToWindow: (ptyId, windowKey) => {
        const target = windowByKey.get(windowKey)
        if (!target) {
          return false
        }
        return ptyWindowHolders.movePty(ptyId, target, () => {})
      }
    },
    catalog: {
      ...basePorts.catalog,
      getMembershipInput: () => ({
        rows: [
          { id: WS_R1_MAIN, repoId: REPO_1.id, path: REPO_1.path, isMainWorktree: true },
          {
            id: WS_R1_FEAT,
            repoId: REPO_1.id,
            path: '/wt/repo-1/feat-0003',
            isMainWorktree: false
          },
          { id: WS_R2_MAIN, repoId: REPO_2.id, path: REPO_2.path, isMainWorktree: true },
          { id: WS_R2_FEAT, repoId: REPO_2.id, path: '/wt/repo-2/feat-0001', isMainWorktree: false }
        ].map((row, index) => ({
          ...row,
          hostId: LOCAL_EXECUTION_HOST_ID,
          head: '0000000000000000000000000000000000000000',
          branch: row.isMainWorktree ? 'main' : `feat-${index}`,
          isBare: false,
          displayName: row.id,
          comment: '',
          linkedIssue: null,
          linkedPR: null,
          linkedLinearIssue: null,
          isArchived: false,
          isUnread: false,
          isPinned: false,
          sortOrder: index,
          lastActivityAt: 0
        }))
      }),
      hasProject: (_hostId, repoId) => repoId === REPO_1.id || repoId === REPO_2.id,
      findWorkspaceRow: (_hostId, workspaceKey) => ({
        exists: [WS_R1_MAIN, WS_R1_FEAT, WS_R2_MAIN, WS_R2_FEAT].includes(workspaceKey),
        isArchived: false
      })
    }
  })

  const runtime = new OrcaRuntimeService(store)
  Object.assign(runtime, { windowOwnership: ownership })
  const worktreeMap = new Map([
    [
      WS_R1_MAIN,
      {
        id: WS_R1_MAIN,
        repoId: REPO_1.id,
        path: REPO_1.path,
        connectionId: null,
        repo: REPO_1,
        folderWorkspace: null
      }
    ],
    [
      WS_R1_FEAT,
      {
        id: WS_R1_FEAT,
        repoId: REPO_1.id,
        path: '/wt/repo-1/feat-0003',
        connectionId: null,
        repo: REPO_1,
        folderWorkspace: null
      }
    ],
    [
      WS_R2_MAIN,
      {
        id: WS_R2_MAIN,
        repoId: REPO_2.id,
        path: REPO_2.path,
        connectionId: null,
        repo: REPO_2,
        folderWorkspace: null
      }
    ],
    [
      WS_R2_FEAT,
      {
        id: WS_R2_FEAT,
        repoId: REPO_2.id,
        path: '/wt/repo-2/feat-0001',
        connectionId: null,
        repo: REPO_2,
        folderWorkspace: null
      }
    ]
  ])
  Object.assign(runtime, {
    resolveWorkspaceSelector: async (selector: string) => {
      const id = selector.startsWith('id:') ? selector.slice(3) : selector
      const found = worktreeMap.get(id)
      if (!found) {
        throw new Error(`Unknown workspace: ${selector}`)
      }
      return found
    },
    resolveTerminalWorkspaceLaunchScope: async (selector: string) => {
      const id = selector.startsWith('id:') ? selector.slice(3) : selector
      const found = worktreeMap.get(id)
      if (!found) {
        throw new Error(`Unknown workspace: ${selector}`)
      }
      return found
    },
    getResolvedWorktreeMap: async () => worktreeMap
  })

  let minted = 0
  const liveEmulators = new Map<string, HeadlessEmulator>()
  const spawnCalls: {
    tabId?: string
    leafId?: string
    historySeed?: PtyHistorySeed
    cols: number
    rows: number
  }[] = []

  const spawn = vi.fn(
    async (args: {
      worktreeId?: string
      tabId?: string
      leafId?: string
      cols: number
      rows: number
      isNewSession?: boolean
      historySeed?: PtyHistorySeed
      onHistorySeeded?: (seeded: boolean) => void
    }): Promise<PtySpawnResult> => {
      const id = `pty-${++minted}`
      spawnCalls.push({
        tabId: args.tabId,
        leafId: args.leafId,
        historySeed: args.historySeed,
        cols: args.cols,
        rows: args.rows
      })
      const worktreeId = args.worktreeId
      if (worktreeId && args.tabId && args.leafId) {
        await store.persistPtyBinding({
          worktreeId,
          tabId: args.tabId,
          leafId: args.leafId,
          ptyId: id,
          mayCreate: false
        })
        ownership.bindPty(id, workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, worktreeId))
      }
      if (providerSupportsHistorySeed) {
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
        // Simulate the fresh shell printing its prompt right after spawn.
        seeded.emulator.writeSync(FRESH_SHELL_PROMPT)
        emulators.push(seeded.emulator)
        liveEmulators.set(id, seeded.emulator)
        if (args.historySeed) {
          args.onHistorySeeded?.(Boolean(seeded.historySeeded))
        }
        return {
          id,
          ...(seeded.historySeeded ? { historySeeded: true as const } : {})
        }
      }
      if (args.historySeed) {
        args.onHistorySeeded?.(false)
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
    const emulator = liveEmulators.get(ptyId)
    if (!emulator) {
      return { id: ptyId, isReattach: true }
    }
    const snap = emulator.getSnapshot()
    return {
      id: ptyId,
      isReattach: true,
      snapshot: snap.snapshotAnsi,
      snapshotCols: snap.cols,
      snapshotRows: snap.rows
    }
  }

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attachPaneView only reads these four fields on PtySpawnIpcDeps.
  const attachDeps = {
    getLocalPtyStartupPromise: () => undefined,
    transitionSpawnHiddenRendererPtyDeliveryState: () => {},
    ptyWindowHolders,
    runtime
  } as unknown as PtySpawnIpcDeps

  const r2MainFilePath = getTerminalScrollbackSnapshotPath(r2MainRef, { snapshotRoot })
  if (!r2MainFilePath) {
    throw new Error('Failed to resolve test scrollback snapshot path')
  }

  return {
    dir,
    snapshotRoot,
    store,
    runtime,
    ownership,
    ptyWindowHolders,
    mainWin,
    wsWin,
    projWin,
    attachDeps,
    spawnCalls,
    r2MainRef,
    r2MainFilePath,
    r1FeatHistory,
    r2MainHistory,
    r2FeatHistory
  }
}

afterEach(async () => {
  runPtyIpcSpawnMock.handler = null
  for (const terminal of terminals.splice(0)) {
    terminal.dispose()
  }
  for (const emulator of emulators.splice(0)) {
    emulator.dispose()
  }
  await closeTestStores()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('parked terminal history activation (multiwindow)', () => {
  it('restores parked local-only scrollback before new output when activated in the main window without moving', async () => {
    const h = makeHarness()

    const started = await h.runtime.ensureRestoredPaneStarted({
      worktreeId: WS_R1_FEAT,
      tabId: TAB_R1_FEAT,
      leafId: LEAF_R1_FEAT
    })
    expect(started?.id).toBeTruthy()
    const ptyId = started!.id

    // A session save before the showing window attaches must not consume the parked record.
    h.store.setWorkspaceSession({ ...h.store.getWorkspaceSession() })
    expect(
      h.store.getWorkspaceSession().localOnlyScrollbackByTabId?.[TAB_R1_FEAT]?.[LEAF_R1_FEAT]
    ).toBe(h.r1FeatHistory)

    const reply = await attachPaneView(
      h.attachDeps,
      { worktreeId: WS_R1_FEAT, tabId: TAB_R1_FEAT, leafId: LEAF_R1_FEAT, cols: 120, rows: 40 },
      h.mainWin.event
    )
    expect(reply.state).toBe('attached')
    if (reply.state !== 'attached') {
      throw new Error('expected attached reply')
    }

    const xterm = new Terminal({ cols: 120, rows: 40, scrollback: 5_000, allowProposedApi: true })
    terminals.push(xterm)
    await paintAttachPayloadAndLiveOutput(xterm, reply.terminal, '')

    const lines = readNormalBufferLines(xterm)
    const fullText = lines.join('\n')
    expect(fullText.split(MARKER).length - 1).toBe(SEED_LINES)
    expect(fullText).toContain(FRESH_SHELL_PROMPT)
    expect(fullText.lastIndexOf(MARKER)).toBeLessThan(fullText.indexOf(FRESH_SHELL_PROMPT))

    // Only after the showing window confirms delivery is the parked record retired.
    h.runtime.confirmParkedScrollbackDelivered(
      makePaneKey(TAB_R1_FEAT, LEAF_R1_FEAT),
      ptyId,
      h.mainWin.event.sender.id
    )
    expect(h.store.getWorkspaceSession().localOnlyScrollbackByTabId?.[TAB_R1_FEAT]).toBeUndefined()
  })

  it('restores parked local-only scrollback and snapshot files after moving a workspace and a project to their own windows', async () => {
    const h = makeHarness()

    // Move workspace repo-1/feat-0003 to its own window and project repo-2 to its own window.
    const wsClaim = await h.ownership.claim(
      { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_R1_FEAT },
      'new-window',
      { cause: 'user', select: true }
    )
    expect(wsClaim.ok).toBe(true)
    const projClaim = await h.ownership.claim(
      { kind: 'project', hostId: LOCAL_EXECUTION_HOST_ID, repoId: REPO_2.id },
      'new-window',
      { cause: 'user', select: true }
    )
    expect(projClaim.ok).toBe(true)

    // 1. Activate repo-1/feat-0003 (local-only scrollback) in win-ws.
    const startedWs = await h.runtime.ensureRestoredPaneStarted({
      worktreeId: WS_R1_FEAT,
      tabId: TAB_R1_FEAT,
      leafId: LEAF_R1_FEAT
    })
    expect(startedWs?.id).toBeTruthy()
    const wsPtyId = startedWs!.id

    // Wrong window (main) is refused and cannot consume the parked record.
    const wrongWinReply = await attachPaneView(
      h.attachDeps,
      { worktreeId: WS_R1_FEAT, tabId: TAB_R1_FEAT, leafId: LEAF_R1_FEAT, cols: 120, rows: 40 },
      h.mainWin.event
    )
    expect(wrongWinReply).toEqual({ state: 'unknown' })
    h.store.setWorkspaceSession({ ...h.store.getWorkspaceSession() })
    expect(
      h.store.getWorkspaceSession().localOnlyScrollbackByTabId?.[TAB_R1_FEAT]?.[LEAF_R1_FEAT]
    ).toBe(h.r1FeatHistory)

    const wsReply = await attachPaneView(
      h.attachDeps,
      { worktreeId: WS_R1_FEAT, tabId: TAB_R1_FEAT, leafId: LEAF_R1_FEAT, cols: 120, rows: 40 },
      h.wsWin.event
    )
    expect(wsReply.state).toBe('attached')
    if (wsReply.state !== 'attached') {
      throw new Error('expected attached reply for workspace window')
    }
    const wsXterm = new Terminal({ cols: 120, rows: 40, scrollback: 5_000, allowProposedApi: true })
    terminals.push(wsXterm)
    await paintAttachPayloadAndLiveOutput(wsXterm, wsReply.terminal, '')
    const wsText = readNormalBufferLines(wsXterm).join('\n')
    expect(wsText.split(MARKER).length - 1).toBe(SEED_LINES)
    expect(wsText.lastIndexOf(MARKER)).toBeLessThan(wsText.indexOf(FRESH_SHELL_PROMPT))

    // 2. Activate repo-2 main (on-disk scrollback snapshot file) in win-proj.
    const startedProj = await h.runtime.ensureRestoredPaneStarted({
      worktreeId: WS_R2_MAIN,
      tabId: TAB_R2_MAIN,
      leafId: LEAF_R2_MAIN
    })
    expect(startedProj?.id).toBeTruthy()
    const projPtyId = startedProj!.id

    // Intervening save before win-proj attaches must keep both the ref and the v1-*.bin file on disk.
    h.store.setWorkspaceSession({ ...h.store.getWorkspaceSession() })
    expect(
      h.store.getWorkspaceSession().terminalLayoutsByTabId[TAB_R2_MAIN]?.scrollbackRefsByLeafId?.[
        LEAF_R2_MAIN
      ]
    ).toBe(h.r2MainRef)
    expect(existsSync(h.r2MainFilePath)).toBe(true)

    const projReply = await attachPaneView(
      h.attachDeps,
      { worktreeId: WS_R2_MAIN, tabId: TAB_R2_MAIN, leafId: LEAF_R2_MAIN, cols: 120, rows: 40 },
      h.projWin.event
    )
    expect(projReply.state).toBe('attached')
    if (projReply.state !== 'attached') {
      throw new Error('expected attached reply for project window')
    }
    const projXterm = new Terminal({
      cols: 120,
      rows: 40,
      scrollback: 5_000,
      allowProposedApi: true
    })
    terminals.push(projXterm)
    await paintAttachPayloadAndLiveOutput(projXterm, projReply.terminal, '')
    const projText = readNormalBufferLines(projXterm).join('\n')
    expect(projText.split(MARKER).length - 1).toBe(SEED_LINES)
    expect(projText.lastIndexOf(MARKER)).toBeLessThan(projText.indexOf(FRESH_SHELL_PROMPT))

    // Confirm delivery for both destination windows: parked records retire while untouched repo-2/feat-0001 stays intact.
    h.runtime.confirmParkedScrollbackDelivered(
      makePaneKey(TAB_R1_FEAT, LEAF_R1_FEAT),
      wsPtyId,
      h.wsWin.event.sender.id
    )
    h.runtime.confirmParkedScrollbackDelivered(
      makePaneKey(TAB_R2_MAIN, LEAF_R2_MAIN),
      projPtyId,
      h.projWin.event.sender.id
    )
    expect(h.store.getWorkspaceSession().localOnlyScrollbackByTabId?.[TAB_R1_FEAT]).toBeUndefined()
    expect(
      h.store.getWorkspaceSession().terminalLayoutsByTabId[TAB_R2_MAIN]?.scrollbackRefsByLeafId
    ).toBeUndefined()
    await vi.waitFor(() => {
      expect(existsSync(h.r2MainFilePath)).toBe(false)
    })
    expect(
      h.store.getWorkspaceSession().localOnlyScrollbackByTabId?.[TAB_R2_FEAT]?.[LEAF_R2_FEAT]
    ).toBe(h.r2FeatHistory)
  })

  it('delivers parked history via coldRestore when the provider does not accept historySeed and preserves parked state if the PTY exits before delivery', async () => {
    const h = makeHarness({ providerSupportsHistorySeed: false })

    const started = await h.runtime.ensureRestoredPaneStarted({
      worktreeId: WS_R2_MAIN,
      tabId: TAB_R2_MAIN,
      leafId: LEAF_R2_MAIN
    })
    expect(started?.id).toBeTruthy()
    const ptyId = started!.id

    // Delivery fallback gives the showing window a coldRestore payload painted before new output.
    const reply = await attachPaneView(
      h.attachDeps,
      { worktreeId: WS_R2_MAIN, tabId: TAB_R2_MAIN, leafId: LEAF_R2_MAIN, cols: 120, rows: 40 },
      h.mainWin.event
    )
    expect(reply.state).toBe('attached')
    if (reply.state !== 'attached') {
      throw new Error('expected attached reply')
    }
    expect(reply.terminal.coldRestore?.scrollback).toContain(MARKER)

    const xterm = new Terminal({ cols: 120, rows: 40, scrollback: 5_000, allowProposedApi: true })
    terminals.push(xterm)
    await paintAttachPayloadAndLiveOutput(xterm, reply.terminal, FRESH_SHELL_PROMPT)
    const text = readNormalBufferLines(xterm).join('\n')
    expect(text.split(MARKER).length - 1).toBe(SEED_LINES)
    expect(text.lastIndexOf(MARKER)).toBeLessThan(text.indexOf(FRESH_SHELL_PROMPT))

    // Before confirmation, the snapshot file is still on disk.
    expect(existsSync(h.r2MainFilePath)).toBe(true)

    // If the PTY crashes/exits before confirmation (leaving the pane open), the parked ref and file stay intact for the next activation.
    await h.runtime.onPtyExit(ptyId, 1)
    // Even an intervening save before retirePtyBinding finishes cannot prune the unconfirmed parked record.
    h.store.setWorkspaceSession({ ...h.store.getWorkspaceSession() })
    await h.store.retirePtyBinding({
      worktreeId: WS_R2_MAIN,
      tabId: TAB_R2_MAIN,
      leafId: LEAF_R2_MAIN,
      ptyId
    })
    h.store.setWorkspaceSession({ ...h.store.getWorkspaceSession() })
    expect(
      h.store.getWorkspaceSession().terminalLayoutsByTabId[TAB_R2_MAIN]?.scrollbackRefsByLeafId?.[
        LEAF_R2_MAIN
      ]
    ).toBe(h.r2MainRef)
    expect(existsSync(h.r2MainFilePath)).toBe(true)
  })

  it('preserves a dormant split sibling leaf when the first leaf activates and retires', async () => {
    const h = makeHarness()
    const siblingLeafId = '8f39246c-5ea8-41d5-9382-7f0518bb109b'
    const siblingHistory = makeSeededHistory('r2-main-sibling')
    const siblingRef = writeTerminalScrollbackSnapshotSync({
      tabId: TAB_R2_MAIN,
      leafId: siblingLeafId,
      buffer: siblingHistory,
      storage: { snapshotRoot: h.snapshotRoot }
    })
    if (!siblingRef) {
      throw new Error('Failed to write sibling snapshot')
    }
    const siblingFilePath = getTerminalScrollbackSnapshotPath(siblingRef, {
      snapshotRoot: h.snapshotRoot
    })
    if (!siblingFilePath) {
      throw new Error('Failed to resolve sibling scrollback snapshot path')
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
          scrollbackRefsByLeafId: {
            [LEAF_R2_MAIN]: h.r2MainRef,
            [siblingLeafId]: siblingRef
          }
        }
      }
    })

    // Activate and confirm delivery for leaf 1; sibling leaf 2's snapshot ref and file must stay intact.
    const started1 = await h.runtime.ensureRestoredPaneStarted({
      worktreeId: WS_R2_MAIN,
      tabId: TAB_R2_MAIN,
      leafId: LEAF_R2_MAIN
    })
    expect(started1?.id).toBeTruthy()
    const reply1 = await attachPaneView(
      h.attachDeps,
      { worktreeId: WS_R2_MAIN, tabId: TAB_R2_MAIN, leafId: LEAF_R2_MAIN, cols: 120, rows: 40 },
      h.mainWin.event
    )
    expect(reply1.state).toBe('attached')
    h.runtime.confirmParkedScrollbackDelivered(
      makePaneKey(TAB_R2_MAIN, LEAF_R2_MAIN),
      started1!.id,
      h.mainWin.event.sender.id
    )
    expect(
      h.store.getWorkspaceSession().terminalLayoutsByTabId[TAB_R2_MAIN]?.scrollbackRefsByLeafId
    ).toEqual({ [siblingLeafId]: siblingRef })
    expect(existsSync(siblingFilePath)).toBe(true)

    // Now activate sibling leaf 2 and verify all 260 lines are painted before the fresh shell prompt.
    const started2 = await h.runtime.ensureRestoredPaneStarted({
      worktreeId: WS_R2_MAIN,
      tabId: TAB_R2_MAIN,
      leafId: siblingLeafId
    })
    expect(started2?.id).toBeTruthy()
    const reply2 = await attachPaneView(
      h.attachDeps,
      { worktreeId: WS_R2_MAIN, tabId: TAB_R2_MAIN, leafId: siblingLeafId, cols: 120, rows: 40 },
      h.mainWin.event
    )
    expect(reply2.state).toBe('attached')
    if (reply2.state !== 'attached') {
      throw new Error('expected attached reply for sibling leaf')
    }
    const xterm2 = new Terminal({ cols: 120, rows: 40, scrollback: 5_000, allowProposedApi: true })
    terminals.push(xterm2)
    await paintAttachPayloadAndLiveOutput(xterm2, reply2.terminal, '')
    const text2 = readNormalBufferLines(xterm2).join('\n')
    expect(text2.split(MARKER).length - 1).toBe(SEED_LINES)
    expect(text2).toContain('[r2-main-sibling] line 259')
    expect(text2.lastIndexOf(MARKER)).toBeLessThan(text2.indexOf(FRESH_SHELL_PROMPT))
  })
})
