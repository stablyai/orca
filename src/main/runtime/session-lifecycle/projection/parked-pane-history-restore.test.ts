import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { open as fsOpen } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isMovedPaneHistorySessionId } from '../../../../shared/orcad-migration/orcad-migration-terminal-history'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import {
  TerminalStreamOpcode,
  decodeTerminalStreamText
} from '../../../../shared/terminal/stream/terminal-stream-protocol'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { TerminalTab } from '../../../../shared/workspace-layout/terminal-tab-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { coldRestorePayloadFromInfo } from '../../../daemon/history/restoration/cold-restore-payload-cache'
import { HistoryReader } from '../../../daemon/history/restoration/history-reader'
import { getHistorySessionDirName } from '../../../daemon/history/storage/history-paths'
import type { DaemonPtyAdapter } from '../../../daemon/providers/adapter/daemon-pty-adapter'
import { DegradedDaemonPtyProvider } from '../../../daemon/providers/routing/degraded-daemon-pty-provider'
import { adoptStablePane } from '../../../ipc/pty/pane/adopt-stable'
import { seedHeadlessTerminalFromSpawnResult } from '../../../ipc/pty/pane/terminal-spawn-restore'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../../ipc/pty/provider/registry'
import { movedPaneHistorySessionId } from '../../../persistence/migrating-orcad-catalog/terminal-history/orcad-terminal-history-installer'
import {
  closeTestStores,
  createStore,
  testState
} from '../../../persistence/persistence-test-harness'
import { writeTerminalScrollbackSnapshotSync } from '../../../pty/scrollback/terminal-scrollback-snapshots'
import type { IPtyProvider, PtySpawnOptions } from '../../../providers/pty/provider-contract'
import { OrcaRuntimeService } from '../../orca-runtime'
import type { TerminalMultiplexConnection } from '../../rpc/methods/terminal/terminal-multiplex-connection'
import { publishMultiplexInitialSnapshot } from '../../rpc/methods/terminal/terminal-multiplex-initial-snapshot'
import { serializeBudgetedMobileSnapshot } from '../../rpc/methods/terminal/terminal-snapshot-publication'
import type { TerminalMultiplexStream } from '../../rpc/methods/terminal/terminal-stream-types'

const MARKER_PREFIX = '2026-12-07T10:00:00Z'

const LEAF_1 = '11111111-1111-4111-8111-111111111111'
const LEAF_2 = '22222222-2222-4222-8222-222222222222'
const LEAF_3 = '33333333-3333-4333-8333-333333333333'
const LEAF_4 = '44444444-4444-4444-8444-444444444444'
const LEAF_5 = '55555555-5555-4555-8555-555555555555'
const LEAF_6 = '66666666-6666-4666-8666-666666666666'
const LEAF_7 = '77777777-7777-4777-8777-777777777777'

function make260Lines(tag: string): string {
  return `${Array.from({ length: 260 }, (_, i) => `${MARKER_PREFIX} ${tag} line-${i}`).join('\r\n')}\r\n`
}

function countMarkers(text: string): number {
  return text.split(MARKER_PREFIX).length - 1
}

function makeLeafLayout(
  leafId: string,
  extra?: Partial<WorkspaceSessionState['terminalLayoutsByTabId'][string]>
): WorkspaceSessionState['terminalLayoutsByTabId'][string] {
  return { root: { type: 'leaf', leafId }, activeLeafId: leafId, expandedLeafId: null, ...extra }
}

function makeSplitLayout(
  first: string,
  second: string,
  extra?: Partial<WorkspaceSessionState['terminalLayoutsByTabId'][string]>
): WorkspaceSessionState['terminalLayoutsByTabId'][string] {
  return {
    root: {
      type: 'split',
      direction: 'vertical',
      first: { type: 'leaf', leafId: first },
      second: { type: 'leaf', leafId: second },
      ratio: 0.5
    },
    activeLeafId: first,
    expandedLeafId: null,
    ...extra
  }
}

function makeTerminalTab(id: string, worktreeId: string, startupCwd?: string): TerminalTab {
  return {
    id,
    ptyId: null,
    worktreeId,
    title: 'Terminal',
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 100,
    ...(startupCwd ? { startupCwd } : {})
  }
}

function makeRepo(id: string, path: string) {
  return {
    id,
    path,
    displayName: id,
    badgeColor: '#3b82f6',
    addedAt: 1,
    connectionId: null,
    kind: 'git' as const
  }
}

describe('parked terminal history restoration through the terminal host', () => {
  let tempDir: string
  let historyDir: string
  let snapshotRoot: string
  const priorLocalProvider = getLocalPtyProvider()

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'orca-parked-history-'))
    testState.dir = join(tempDir, 'user-data')
    mkdirSync(testState.dir, { recursive: true })
    historyDir = join(testState.dir, 'terminal-history')
    snapshotRoot = join(testState.dir, 'terminal-scrollback')
  })

  afterEach(async () => {
    setLocalPtyProvider(priorLocalProvider)
    vi.restoreAllMocks()
    await closeTestStores()
    rmSync(tempDir, { recursive: true, force: true })
  })

  function writeRef(tabId: string, leafId: string, tag: string): string {
    const ref = writeTerminalScrollbackSnapshotSync({
      tabId,
      leafId,
      buffer: make260Lines(tag),
      storage: { snapshotRoot }
    })
    expect(ref).toBeTruthy()
    return ref!
  }

  function seedSingleWorktree(
    name: string,
    build: (wt: string, repoPath: string) => WorkspaceSessionState,
    options: { failSpawnOnce?: boolean } = {}
  ) {
    const repoPath = join(tempDir, name)
    mkdirSync(repoPath, { recursive: true })
    const wt = `${name}::${repoPath}`
    const store = openSeededStore([makeRepo(name, repoPath)], build(wt, repoPath))
    const rt = setupRuntimeWithDaemonHistory(
      store,
      { [wt]: { repoId: name, path: repoPath } },
      options
    )
    return { repoPath, wt, store, ...rt }
  }

  function openSeededStore(
    repos: ReturnType<typeof makeRepo>[],
    workspaceSession: WorkspaceSessionState
  ) {
    const store = createStore()
    for (const repo of repos) {
      store.addRepo(repo)
    }
    store.setWorkspaceSession(workspaceSession)
    store.flushOrThrow()
    return store
  }

  function setupRuntimeWithDaemonHistory(
    store: ReturnType<typeof createStore>,
    workspaces: Record<string, { repoId: string; path: string; connectionId?: string | null }>,
    options: { failSpawnOnce?: boolean } = {}
  ) {
    const runtime = new OrcaRuntimeService(store)
    const spawnedCalls: { sessionId?: string; tabId?: string; leafId?: string }[] = []
    const daemonSeededBySessionId = new Map<string, string>()
    let minted = 0
    let remainingFailures = options.failSpawnOnce ? 1 : 0

    const lookup = (selector: string) => {
      const id = selector.startsWith('id:') ? selector.slice(3) : selector
      const ws = workspaces[id]
      if (!ws) {
        throw new Error(`unknown workspace ${selector}`)
      }
      return { id, repoId: ws.repoId, path: ws.path, connectionId: ws.connectionId ?? null }
    }

    Object.assign(runtime, {
      resolveWorkspaceSelector: async (selector: string) => lookup(selector),
      resolveTerminalWorkspaceLaunchScope: async (selector: string) => {
        const ws = lookup(selector)
        return {
          ...ws,
          repo: store.getRepo(ws.repoId) ?? makeRepo(ws.repoId, ws.path),
          folderWorkspace: null
        }
      },
      getResolvedWorktreeMap: async () =>
        new Map(Object.keys(workspaces).map((id) => [id, lookup(id)])),
      refreshPtyWorktreeRecordsFromController: async () => new Set(daemonSeededBySessionId.keys())
    })

    runtime.setPtyController({
      spawn: async (args) => {
        spawnedCalls.push({
          sessionId: args.sessionId,
          tabId: args.tabId,
          leafId: args.leafId
        })
        if (remainingFailures > 0) {
          remainingFailures -= 1
          throw new Error('simulated_crash_before_bind')
        }
        const id = args.sessionId ?? `fresh-${++minted}`
        const alreadyLive = daemonSeededBySessionId.has(id)
        const reader = new HistoryReader(historyDir)
        let coldRestore: ReturnType<typeof coldRestorePayloadFromInfo> = null
        let snapshot: string | undefined
        if (alreadyLive) {
          snapshot = daemonSeededBySessionId.get(id)
        } else {
          const restoreInfo = await reader.detectColdRestore(id)
          coldRestore = restoreInfo ? coldRestorePayloadFromInfo(restoreInfo) : null
          daemonSeededBySessionId.set(id, `${coldRestore?.scrollback ?? ''}$ prompt\r\n`)
        }
        if (args.worktreeId && args.tabId && args.leafId) {
          const persisted = await store.persistPtyBinding({
            worktreeId: args.worktreeId,
            tabId: args.tabId,
            leafId: args.leafId,
            ptyId: id,
            origin: 'spawn'
          })
          expect(persisted).toBe(true)
        }
        const result = {
          id,
          pid: 1000 + minted,
          ...(alreadyLive ? { isReattach: true, snapshot } : {}),
          ...(!alreadyLive && coldRestore ? { coldRestore } : {})
        }
        seedHeadlessTerminalFromSpawnResult(runtime, result)
        return result
      },
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null
    })

    return { runtime, spawnedCalls, daemonSeededBySessionId }
  }

  it('restores parked history in the main window from all three homes, keeps untouched buffers intact, and stays downgrade-readable', async () => {
    const repoPath = join(tempDir, 'repo-001')
    mkdirSync(repoPath, { recursive: true })
    const wt = `repo-1::${repoPath}`
    const tabLocal = 'tab-local-only'
    const tabInline = 'tab-inline-buf'
    const tabRef = 'tab-ref-file'
    const tabUntouched = 'tab-untouched'

    const ref = writeRef(tabRef, LEAF_3, 'ref-file')

    const session: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: {
        [wt]: [
          makeTerminalTab(tabLocal, wt, join(repoPath, 'sub')),
          makeTerminalTab(tabInline, wt),
          makeTerminalTab(tabRef, wt),
          makeTerminalTab(tabUntouched, wt)
        ]
      },
      terminalLayoutsByTabId: {
        [tabLocal]: makeLeafLayout(LEAF_1, {
          lastGridsByLeafId: { [LEAF_1]: { cols: 132, rows: 41 } }
        }),
        [tabInline]: makeLeafLayout(LEAF_2, {
          buffersByLeafId: { [LEAF_2]: make260Lines('inline-buf') }
        }),
        [tabRef]: makeLeafLayout(LEAF_3, { scrollbackRefsByLeafId: { [LEAF_3]: ref! } }),
        [tabUntouched]: makeLeafLayout(LEAF_4)
      },
      localOnlyScrollbackByTabId: {
        [tabLocal]: { [LEAF_1]: make260Lines('local-only') },
        [tabUntouched]: { [LEAF_4]: make260Lines('untouched') }
      }
    }

    const store = openSeededStore([makeRepo('repo-1', repoPath)], session)
    // Store#setWorkspaceSession eagerly externalizes buffersByLeafId on sync writes; keep tabInline
    // unmigrated so this test exercises all three parked-buffer homes directly.
    const beforeActivate = store.getWorkspaceSession()
    beforeActivate.terminalLayoutsByTabId[tabInline] = makeLeafLayout(LEAF_2, {
      buffersByLeafId: { [LEAF_2]: make260Lines('inline-buf') }
    })
    expect(beforeActivate.localOnlyScrollbackByTabId?.[tabLocal]?.[LEAF_1]).toBeTruthy()
    expect(beforeActivate.terminalLayoutsByTabId[tabInline]?.buffersByLeafId?.[LEAF_2]).toBeTruthy()
    expect(
      beforeActivate.terminalLayoutsByTabId[tabInline]?.scrollbackRefsByLeafId?.[LEAF_2]
    ).toBeUndefined()
    expect(
      beforeActivate.terminalLayoutsByTabId[tabRef]?.scrollbackRefsByLeafId?.[LEAF_3]
    ).toBeTruthy()
    const { runtime } = setupRuntimeWithDaemonHistory(store, {
      [wt]: { repoId: 'repo-1', path: repoPath }
    })

    for (const [tabId, leafId, expectedTag] of [
      [tabLocal, LEAF_1, 'local-only'],
      [tabInline, LEAF_2, 'inline-buf'],
      [tabRef, LEAF_3, 'ref-file']
    ] as const) {
      const started = await runtime.ensureRestoredPaneStarted({ worktreeId: wt, tabId, leafId })
      const expectedId = movedPaneHistorySessionId(wt, makePaneKey(tabId, leafId))
      expect(started?.id).toBe(expectedId)

      // Downgrade check: a fresh HistoryReader (same scrollback.bin reader as v1.4.306) reads the same 260 lines.
      const releaseReader = new HistoryReader(historyDir)
      const restored = await releaseReader.detectColdRestore(expectedId)
      expect(restored).not.toBeNull()
      expect(countMarkers(restored!.snapshotAnsi)).toBe(260)
      expect(restored!.snapshotAnsi).toContain(`${expectedTag} line-0`)
      expect(restored!.snapshotAnsi).toContain(`${expectedTag} line-259`)
      if (tabId === tabLocal) {
        expect(restored!.cols).toBe(132)
        expect(restored!.rows).toBe(41)
        expect(restored!.cwd).toBe(join(repoPath, 'sub'))
      }
    }

    // Simulate the next session save (e.g., renderer checkpoint): pruneLocalTerminalScrollbackBuffers runs.
    store.setWorkspaceSession(store.getWorkspaceSession())
    store.flushOrThrow()
    const saved = store.getWorkspaceSession()
    // Bound tabs are pruned; untouched parked tab keeps its buffer byte-for-byte.
    expect(saved.localOnlyScrollbackByTabId?.[tabLocal]).toBeUndefined()
    expect(saved.terminalLayoutsByTabId[tabInline]?.buffersByLeafId).toBeUndefined()
    expect(saved.terminalLayoutsByTabId[tabRef]?.scrollbackRefsByLeafId).toBeUndefined()
    expect(saved.localOnlyScrollbackByTabId?.[tabUntouched]?.[LEAF_4]).toBe(
      make260Lines('untouched')
    )
    expect('pendingParkedScrollbackByPaneKey' in saved).toBe(false)
  })

  it('installs a parked split sibling even when the first leaf starts with a stored ID, keeping that stored ID', async () => {
    const tabId = 'tab-mixed-split'
    const refB = writeRef(tabId, LEAF_2, 'mixed-split-b')
    let storedLeafAId = ''
    const {
      repoPath,
      wt,
      store: store1,
      runtime: rt1
    } = seedSingleWorktree('repo-mixed', (w) => {
      storedLeafAId = `${w}@@prior-live-a`
      return {
        ...getDefaultWorkspaceSession(),
        tabsByWorktree: { [w]: [makeTerminalTab(tabId, w)] },
        terminalLayoutsByTabId: {
          [tabId]: makeSplitLayout(LEAF_1, LEAF_2, {
            ptyIdsByLeafId: { [LEAF_1]: storedLeafAId },
            scrollbackRefsByLeafId: { [LEAF_2]: refB }
          })
        }
      }
    })

    const startedA = await rt1.ensureRestoredPaneStarted({ worktreeId: wt, tabId, leafId: LEAF_1 })
    expect(startedA?.id).toBe(storedLeafAId)
    store1.setWorkspaceSession(store1.getWorkspaceSession())
    store1.flushOrThrow()
    await closeTestStores()

    // Reopen SQLite and activate sibling B: its 260-line history must still restore.
    const store2 = createStore()
    const rt2 = setupRuntimeWithDaemonHistory(store2, {
      [wt]: { repoId: 'repo-mixed', path: repoPath }
    })
    const startedB = await rt2.runtime.ensureRestoredPaneStarted({
      worktreeId: wt,
      tabId,
      leafId: LEAF_2
    })
    expect(startedB?.id).toBeTruthy()
    expect(countMarkers(rt2.daemonSeededBySessionId.get(startedB!.id) ?? '')).toBe(260)
    expect(rt2.daemonSeededBySessionId.get(startedB!.id)).toContain('mixed-split-b line-259')
  })

  it('keeps an unstarted split sibling discoverable from saved state on downgrade and restart after leaf A binds', async () => {
    const tabId = 'tab-split'
    const refB = writeRef(tabId, LEAF_2, 'split-leaf-b')
    const {
      repoPath,
      wt,
      store: store1,
      runtime: rt1
    } = seedSingleWorktree('repo-split', (w) => ({
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: { [w]: [makeTerminalTab(tabId, w)] },
      terminalLayoutsByTabId: {
        [tabId]: makeSplitLayout(LEAF_1, LEAF_2, { scrollbackRefsByLeafId: { [LEAF_2]: refB } })
      },
      localOnlyScrollbackByTabId: { [tabId]: { [LEAF_1]: make260Lines('split-leaf-a') } }
    }))

    const startedA = await rt1.ensureRestoredPaneStarted({ worktreeId: wt, tabId, leafId: LEAF_1 })
    expect(startedA?.id).toBe(movedPaneHistorySessionId(wt, makePaneKey(tabId, LEAF_1)))
    store1.setWorkspaceSession(store1.getWorkspaceSession())
    store1.flushOrThrow()

    const saved = store1.getWorkspaceSession()
    const savedLeafBId = saved.terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId?.[LEAF_2]
    expect(savedLeafBId).toBeTruthy()
    const releaseB = await new HistoryReader(historyDir).detectColdRestore(savedLeafBId!)
    expect(countMarkers(releaseB?.snapshotAnsi ?? '')).toBe(260)
    expect(releaseB?.snapshotAnsi).toContain('split-leaf-b line-259')
    await closeTestStores()

    const store2 = createStore()
    const rt2 = setupRuntimeWithDaemonHistory(store2, {
      [wt]: { repoId: 'repo-split', path: repoPath }
    })
    const startedB = await rt2.runtime.ensureRestoredPaneStarted({
      worktreeId: wt,
      tabId,
      leafId: LEAF_2
    })
    const expectedB = movedPaneHistorySessionId(wt, makePaneKey(tabId, LEAF_2))
    expect(startedB?.id).toBe(expectedB)
    const reader = new HistoryReader(historyDir)
    expect(countMarkers((await reader.detectColdRestore(startedA!.id))?.snapshotAnsi ?? '')).toBe(
      260
    )
    const restoredB = await reader.detectColdRestore(expectedB)
    expect(countMarkers(restoredB?.snapshotAnsi ?? '')).toBe(260)
    expect(restoredB!.snapshotAnsi).toContain('split-leaf-b line-259')
  })

  it('survives crash before bind and adopts the running pane across app restart via real adoptStablePane with zero doubling', async () => {
    const tabId = 'tab-restart'
    const {
      repoPath,
      wt,
      store: store1,
      runtime: rt1,
      daemonSeededBySessionId
    } = seedSingleWorktree(
      'repo-restart',
      (w) => ({
        ...getDefaultWorkspaceSession(),
        tabsByWorktree: { [w]: [makeTerminalTab(tabId, w)] },
        terminalLayoutsByTabId: { [tabId]: makeLeafLayout(LEAF_1) },
        localOnlyScrollbackByTabId: { [tabId]: { [LEAF_1]: make260Lines('restart-once') } }
      }),
      { failSpawnOnce: true }
    )

    await expect(
      rt1.ensureRestoredPaneStarted({ worktreeId: wt, tabId, leafId: LEAF_1 })
    ).rejects.toThrow('simulated_crash_before_bind')
    store1.flushOrThrow()
    expect(store1.getWorkspaceSession().localOnlyScrollbackByTabId?.[tabId]?.[LEAF_1]).toBe(
      make260Lines('restart-once')
    )

    const started = await rt1.ensureRestoredPaneStarted({ worktreeId: wt, tabId, leafId: LEAF_1 })
    const expectedId = movedPaneHistorySessionId(wt, makePaneKey(tabId, LEAF_1))
    expect(started?.id).toBe(expectedId)
    const liveDaemonSnapshot = daemonSeededBySessionId.get(expectedId)!
    expect(countMarkers(liveDaemonSnapshot)).toBe(260)
    store1.flushOrThrow()
    await closeTestStores()

    const store2 = createStore()
    const rt2 = setupRuntimeWithDaemonHistory(store2, {
      [wt]: { repoId: 'repo-restart', path: repoPath }
    })
    const attachSpawns: PtySpawnOptions[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test provider implements the attachOnly path adoptStablePane invokes.
    setLocalPtyProvider({
      spawn: async (opts: PtySpawnOptions) => {
        attachSpawns.push(opts)
        if (!opts.attachOnly || opts.sessionId !== expectedId) {
          throw new Error(`unexpected spawn during adoption: ${JSON.stringify(opts)}`)
        }
        return {
          id: expectedId,
          pid: 2001,
          incarnationId: 'inc-restart-1',
          isReattach: true,
          snapshot: liveDaemonSnapshot
        }
      }
    } as unknown as IPtyProvider)

    const adopted = await adoptStablePane(rt2.runtime, store2, {
      worktreeId: wt,
      tabId,
      leafId: LEAF_1,
      cols: 80,
      rows: 24,
      cwd: repoPath
    })
    expect(adopted?.materialized).toBe(true)
    expect(adopted?.result.id).toBe(expectedId)
    expect(adopted?.result.isReattach).toBe(true)
    expect(countMarkers(adopted?.result.snapshot ?? '')).toBe(260)
    expect(attachSpawns).toHaveLength(1)
    expect(attachSpawns[0]?.attachOnly).toBe(true)
    expect(rt2.spawnedCalls).toHaveLength(0)
    const hostSerialized = await serializeBudgetedMobileSnapshot(
      rt2.runtime,
      expectedId,
      undefined,
      5000
    )
    expect(countMarkers(hostSerialized?.data ?? '')).toBe(260)
    expect(
      countMarkers(
        (await new HistoryReader(historyDir).detectColdRestore(expectedId))?.snapshotAnsi ?? ''
      )
    ).toBe(260)
  })

  it('delivers all 260 lines in a phone/remote subscriber initial multiplex snapshot on phone-only activation', async () => {
    const tabId = 'tab-phone'
    const { wt, runtime } = seedSingleWorktree('repo-phone', (w) => ({
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: { [w]: [makeTerminalTab(tabId, w)] },
      terminalLayoutsByTabId: { [tabId]: makeLeafLayout(LEAF_1) },
      localOnlyScrollbackByTabId: { [tabId]: { [LEAF_1]: make260Lines('phone-snap') } }
    }))

    const activated = await runtime.activateMobileSessionTab(`id:${wt}`, tabId, LEAF_1, {
      person: 'owner',
      notifyClients: false
    })
    const activeTab = activated.tabs.find(
      (candidate) => candidate.type === 'terminal' && candidate.parentTabId === tabId
    )
    expect(activeTab?.type).toBe('terminal')
    if (activeTab?.type !== 'terminal' || !activeTab.ptyId || !activeTab.terminal) {
      throw new Error('expected materialized terminal tab with ptyId and terminal handle')
    }
    expect(isMovedPaneHistorySessionId(activeTab.ptyId)).toBe(true)

    const snapshotChunks: string[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies every stream field publishMultiplexInitialSnapshot reads.
    const stream = {
      streamId: 1,
      terminal: activeTab.terminal,
      ptyId: activeTab.ptyId,
      isMobile: true,
      buffering: true,
      pendingOutput: [],
      ackPendingOutput: [],
      yieldedQueries: [],
      pendingOutputBytes: 0,
      pendingOutputOverflowed: false,
      supportsOutputPause: false,
      supportsOutputPauseDropNotice: false,
      supportsOutputCadence: false,
      inputSessionId: null,
      outputBatcher: { push: vi.fn(), flush: vi.fn() }
    } as unknown as TerminalMultiplexStream
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies the connection methods publishMultiplexInitialSnapshot invokes.
    const connection = {
      runtime,
      streams: new Map([[1, stream]]),
      emit: vi.fn(),
      sendFrame: (_streamId: number, opcode: TerminalStreamOpcode, payload?: Uint8Array) => {
        if (opcode === TerminalStreamOpcode.SnapshotChunk && payload) {
          snapshotChunks.push(decodeTerminalStreamText(payload))
        }
        return true
      }
    } as unknown as TerminalMultiplexConnection

    const published = await publishMultiplexInitialSnapshot(
      connection,
      { streamId: 1, terminal: activeTab.terminal },
      stream
    )
    expect(published).not.toBeNull()
    const snapshotText = snapshotChunks.join('')
    expect(countMarkers(snapshotText)).toBe(260)
    expect(snapshotText).toContain('phone-snap line-0')
    expect(snapshotText).toContain('phone-snap line-259')
  })

  it('returns coldRestore immediately on DegradedDaemonPtyProvider fallback spawns for parked and slept sessions until acknowledged', async () => {
    const writeMeta = (dir: string, cols: number, rows: number, ts: number) =>
      writeFileSync(
        join(dir, 'meta.json'),
        JSON.stringify({
          cwd: tempDir,
          cols,
          rows,
          startedAt: new Date(ts).toISOString(),
          endedAt: null,
          exitCode: null
        })
      )

    const parkedId = movedPaneHistorySessionId('repo-1::/workspace', makePaneKey('t1', LEAF_1))
    const parkedDir = join(historyDir, getHistorySessionDirName(parkedId))
    mkdirSync(parkedDir, { recursive: true })
    writeFileSync(join(parkedDir, 'scrollback.bin'), make260Lines('degraded-parked'))
    writeMeta(parkedDir, 100, 30, 1000)

    const sleptId = 'repo-1::/workspace@@slept-1'
    const sleptDir = join(historyDir, getHistorySessionDirName(sleptId))
    mkdirSync(sleptDir, { recursive: true })
    writeFileSync(
      join(sleptDir, 'checkpoint.json'),
      JSON.stringify({
        checkpointedAt: new Date(2000).toISOString(),
        cwd: tempDir,
        cols: 90,
        rows: 28,
        snapshotAnsi: make260Lines('degraded-slept'),
        scrollbackAnsi: make260Lines('degraded-slept'),
        scrollbackLines: 260,
        rehydrateSequences: '',
        modes: {
          bracketedPaste: false,
          mouseTracking: false,
          applicationCursor: false,
          alternateScreen: false
        }
      })
    )
    writeMeta(sleptDir, 90, 28, 2000)

    const liveFallback = new Set<string>()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fake implements the IPtyProvider lifecycle surface exercised by DegradedDaemonPtyProvider.
    const fallback = {
      spawn: vi.fn(async (opts: PtySpawnOptions) => {
        const id = opts.sessionId ?? 'fallback-fresh'
        if (opts.attachOnly) {
          if (!liveFallback.has(id)) {
            throw new Error(`not found: ${id}`)
          }
          return { id, pid: 55, isReattach: true }
        }
        liveFallback.add(id)
        return { id, pid: 55 }
      }),
      hasPty: (id: string) => liveFallback.has(id),
      listProcesses: async () => [...liveFallback].map((id) => ({ id, pid: 55 })),
      onData: () => () => {},
      onExit: () => () => {},
      onReplay: () => () => {},
      shutdown: async (id: string) => {
        liveFallback.delete(id)
      }
    } as unknown as IPtyProvider
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fake implements the DaemonPtyAdapter hooks used when degraded spawns route to fallback.
    const current = {
      hasPty: () => false,
      listProcesses: async () => [],
      onData: () => () => {},
      onExit: () => () => {},
      onReplay: () => () => {},
      ackColdRestore: vi.fn()
    } as unknown as DaemonPtyAdapter

    const degraded = new DegradedDaemonPtyProvider({
      current,
      legacy: [],
      fallback,
      historyPath: historyDir
    })

    const parkedSpawn = await degraded.spawn({ cols: 80, rows: 24, sessionId: parkedId })
    expect(countMarkers(parkedSpawn.coldRestore?.scrollback ?? '')).toBe(260)
    expect(parkedSpawn.coldRestore?.cols).toBe(100)
    expect(parkedSpawn.coldRestore?.rows).toBe(30)

    const parkedAttach = await degraded.spawn({
      cols: 80,
      rows: 24,
      sessionId: parkedId,
      attachOnly: true
    })
    expect(countMarkers(parkedAttach.coldRestore?.scrollback ?? '')).toBe(260)

    degraded.ackColdRestore(parkedId)
    expect(
      (await degraded.spawn({ cols: 80, rows: 24, sessionId: parkedId, attachOnly: true }))
        .coldRestore
    ).toBeUndefined()

    const sleptSpawn = await degraded.spawn({ cols: 80, rows: 24, sessionId: sleptId })
    expect(countMarkers(sleptSpawn.coldRestore?.scrollback ?? '')).toBe(260)
    expect(sleptSpawn.coldRestore?.scrollback).toContain('degraded-slept line-259')
  })

  it('starts fresh when a snapshot ref file is missing, and fails without pruning on a non-ENOENT install error', async () => {
    const tabMissing = 'tab-missing-ref'
    const tabDenied = 'tab-denied'
    const deniedRef = writeRef(tabDenied, LEAF_2, 'retry-me')
    const deniedRefPath = join(snapshotRoot, `${deniedRef}.bin`)
    const { wt, store, runtime } = seedSingleWorktree('repo-err', (w) => ({
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: { [w]: [makeTerminalTab(tabMissing, w), makeTerminalTab(tabDenied, w)] },
      terminalLayoutsByTabId: {
        [tabMissing]: makeLeafLayout(LEAF_1, {
          scrollbackRefsByLeafId: { [LEAF_1]: 'v1-00000000000000000000000000000000' }
        }),
        [tabDenied]: makeLeafLayout(LEAF_2, { scrollbackRefsByLeafId: { [LEAF_2]: deniedRef } })
      }
    }))

    const startedMissing = await runtime.ensureRestoredPaneStarted({
      worktreeId: wt,
      tabId: tabMissing,
      leafId: LEAF_1
    })
    expect(startedMissing?.id).toBeTruthy()
    expect(isMovedPaneHistorySessionId(startedMissing!.id)).toBe(false)

    // Non-ENOENT install error (EACCES reading snapshot ref): throws and preserves record for retry.
    chmodSync(deniedRefPath, 0o000)
    try {
      await expect(
        runtime.ensureRestoredPaneStarted({ worktreeId: wt, tabId: tabDenied, leafId: LEAF_2 })
      ).rejects.toThrow()
      expect(
        store.getWorkspaceSession().terminalLayoutsByTabId[tabDenied]?.scrollbackRefsByLeafId?.[
          LEAF_2
        ]
      ).toBe(deniedRef)
    } finally {
      chmodSync(deniedRefPath, 0o600)
    }

    const retried = await runtime.ensureRestoredPaneStarted({
      worktreeId: wt,
      tabId: tabDenied,
      leafId: LEAF_2
    })
    const derivedDenied = movedPaneHistorySessionId(wt, makePaneKey(tabDenied, LEAF_2))
    expect(retried?.id).toBe(derivedDenied)
    expect(existsSync(join(historyDir, getHistorySessionDirName(derivedDenied), 'meta.json'))).toBe(
      true
    )
    expect(
      countMarkers(
        (await new HistoryReader(historyDir).detectColdRestore(derivedDenied))?.snapshotAnsi ?? ''
      )
    ).toBe(260)
  })

  it('refuses bind on unreadable, ended, empty-payload, protected/populated, or sync-failing destinations without deleting existing files or source refs, and lets a split sibling start', async () => {
    const tabs = [
      'tab-bad-meta',
      'tab-ended-meta',
      'tab-populated',
      'tab-sync-eio',
      'tab-no-payload'
    ] as const
    const leaves = [LEAF_1, LEAF_2, LEAF_3, LEAF_4, LEAF_5] as const
    const splitTab = 'tab-split-empty-sibling'
    const refs = tabs.map((tabId, i) => writeRef(tabId, leaves[i], `hazard-${i}`))
    const splitRefB = writeRef(splitTab, LEAF_7, 'split-sib-b')
    const { repoPath, wt, store, runtime } = seedSingleWorktree('repo-haz', (w) => ({
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: { [w]: [...tabs, splitTab].map((tabId) => makeTerminalTab(tabId, w)) },
      terminalLayoutsByTabId: {
        ...Object.fromEntries(
          tabs.map((tabId, i) => [
            tabId,
            makeLeafLayout(leaves[i], { scrollbackRefsByLeafId: { [leaves[i]]: refs[i] } })
          ])
        ),
        [splitTab]: makeSplitLayout(LEAF_6, LEAF_7, {
          scrollbackRefsByLeafId: { [LEAF_7]: splitRefB }
        })
      },
      localOnlyScrollbackByTabId: { [splitTab]: { [LEAF_6]: make260Lines('split-sib-a') } }
    }))

    const dirFor = (tabId: string, leafId: string) =>
      join(
        historyDir,
        getHistorySessionDirName(movedPaneHistorySessionId(wt, makePaneKey(tabId, leafId)))
      )
    const metaJson = (endedAt: string | null) =>
      JSON.stringify({
        cwd: repoPath,
        cols: 80,
        rows: 24,
        startedAt: new Date(1000).toISOString(),
        endedAt,
        exitCode: endedAt ? 0 : null
      })

    mkdirSync(dirFor(tabs[0], leaves[0]), { recursive: true })
    writeFileSync(join(dirFor(tabs[0], leaves[0]), 'meta.json'), '{not-valid-json')
    mkdirSync(dirFor(tabs[1], leaves[1]), { recursive: true })
    writeFileSync(
      join(dirFor(tabs[1], leaves[1]), 'meta.json'),
      metaJson(new Date(2000).toISOString())
    )
    mkdirSync(dirFor(tabs[2], leaves[2]), { recursive: true })
    writeFileSync(join(dirFor(tabs[2], leaves[2]), 'output.log'), 'preserved-log')
    writeFileSync(join(dirFor(tabs[2], leaves[2]), '.unreadable-recovery'), 'protected')
    // Valid unended meta.json with missing scrollback.bin (single pane) and empty scrollback.bin (unstarted split sibling B).
    mkdirSync(dirFor(tabs[4], leaves[4]), { recursive: true })
    writeFileSync(join(dirFor(tabs[4], leaves[4]), 'meta.json'), metaJson(null))
    mkdirSync(dirFor(splitTab, LEAF_7), { recursive: true })
    writeFileSync(join(dirFor(splitTab, LEAF_7), 'meta.json'), metaJson(null))
    writeFileSync(join(dirFor(splitTab, LEAF_7), 'scrollback.bin'), '')

    for (const [tabId, leafId, expectedErr] of [
      [tabs[0], leaves[0], 'parked_pane_history_destination_unreadable'],
      [tabs[1], leaves[1], 'parked_pane_history_destination_ended'],
      [tabs[2], leaves[2], 'parked_pane_history_destination_protected'],
      [tabs[4], leaves[4], 'parked_pane_history_not_restorable'],
      [splitTab, LEAF_7, 'parked_pane_history_not_restorable']
    ] as const) {
      await expect(
        runtime.ensureRestoredPaneStarted({ worktreeId: wt, tabId, leafId })
      ).rejects.toThrow(expectedErr)
    }

    await runtime.ensureRestoredPaneStarted({ worktreeId: wt, tabId: splitTab, leafId: LEAF_6 })

    // Injected EIO on copied file sync must fail before publishing meta.json.
    const probePath = join(tempDir, 'sync-proto-probe')
    writeFileSync(probePath, '')
    const probeHandle = await fsOpen(probePath, 'r')
    const fileHandleProto = Object.getPrototypeOf(probeHandle)
    await probeHandle.close()
    vi.spyOn(fileHandleProto, 'sync').mockRejectedValueOnce(
      Object.assign(new Error('disk_eio'), { code: 'EIO' })
    )
    await expect(
      runtime.ensureRestoredPaneStarted({ worktreeId: wt, tabId: tabs[3], leafId: leaves[3] })
    ).rejects.toThrow()
    expect(existsSync(join(dirFor(tabs[3], leaves[3]), 'meta.json'))).toBe(false)

    // Save must keep every failed pane unbound and preserve every 260-line ref file and existing folder copy intact.
    store.setWorkspaceSession(store.getWorkspaceSession())
    store.flushOrThrow()
    for (let i = 0; i < tabs.length; i++) {
      const savedLayout = store.getWorkspaceSession().terminalLayoutsByTabId[tabs[i]]
      expect(savedLayout?.ptyIdsByLeafId?.[leaves[i]]).toBeUndefined()
      expect(savedLayout?.scrollbackRefsByLeafId?.[leaves[i]]).toBe(refs[i])
      expect(existsSync(join(snapshotRoot, `${refs[i]}.bin`))).toBe(true)
    }
    const savedSplit = store.getWorkspaceSession().terminalLayoutsByTabId[splitTab]
    expect(isMovedPaneHistorySessionId(savedSplit?.ptyIdsByLeafId?.[LEAF_6] ?? '')).toBe(true)
    expect(savedSplit?.ptyIdsByLeafId?.[LEAF_7]).toBeUndefined()
    expect(savedSplit?.scrollbackRefsByLeafId?.[LEAF_7]).toBe(splitRefB)
    expect(existsSync(join(snapshotRoot, `${splitRefB}.bin`))).toBe(true)
    expect(existsSync(join(dirFor(tabs[4], leaves[4]), 'meta.json'))).toBe(true)
    expect(existsSync(join(dirFor(splitTab, LEAF_7), 'meta.json'))).toBe(true)
    expect(readFileSync(join(dirFor(tabs[2], leaves[2]), 'output.log'), 'utf8')).toBe(
      'preserved-log'
    )
    expect(readFileSync(join(dirFor(tabs[2], leaves[2]), '.unreadable-recovery'), 'utf8')).toBe(
      'protected'
    )
  })
})
