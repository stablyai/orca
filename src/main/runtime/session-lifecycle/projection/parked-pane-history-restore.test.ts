import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { isMovedPaneHistorySessionId } from '../../../../shared/orcad-migration/orcad-migration-terminal-history'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import {
  TerminalStreamOpcode,
  decodeTerminalStreamText
} from '../../../../shared/terminal/stream/terminal-stream-protocol'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf
} from '../../../../shared/window-ownership/window-claims'
import { wt as membershipRow } from '../../../../shared/window-ownership/window-ownership.test-fixture'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { TerminalTab } from '../../../../shared/workspace-layout/terminal-tab-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { coldRestorePayloadFromInfo } from '../../../daemon/history/restoration/cold-restore-payload-cache'
import { HistoryReader } from '../../../daemon/history/restoration/history-reader'
import { getHistorySessionDirName } from '../../../daemon/history/storage/history-paths'
import type { DaemonPtyAdapter } from '../../../daemon/providers/adapter/daemon-pty-adapter'
import { DegradedDaemonPtyProvider } from '../../../daemon/providers/routing/degraded-daemon-pty-provider'
import { seedHeadlessTerminalFromSpawnResult } from '../../../ipc/pty/pane/terminal-spawn-restore'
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
import type { TerminalMultiplexStream } from '../../rpc/methods/terminal/terminal-stream-types'
import { WindowOwnershipService } from '../../window-ownership/window-ownership'
import { createNoopWindowOwnershipPorts } from '../../window-ownership/window-ownership-validation'

const MARKER_PREFIX = '2026-12-07T10:00:00Z'

const LEAF_1 = '11111111-1111-4111-8111-111111111111'
const LEAF_2 = '22222222-2222-4222-8222-222222222222'
const LEAF_3 = '33333333-3333-4333-8333-333333333333'
const LEAF_4 = '44444444-4444-4444-8444-444444444444'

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

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'orca-parked-history-'))
    testState.dir = join(tempDir, 'user-data')
    mkdirSync(testState.dir, { recursive: true })
    historyDir = join(testState.dir, 'terminal-history')
    snapshotRoot = join(testState.dir, 'terminal-scrollback')
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(tempDir, { recursive: true, force: true })
  })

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

    Object.assign(runtime, {
      resolveWorkspaceSelector: async (selector: string) => {
        const id = selector.startsWith('id:') ? selector.slice(3) : selector
        const ws = workspaces[id]
        if (!ws) {
          throw new Error(`unknown workspace ${selector}`)
        }
        return { id, repoId: ws.repoId, path: ws.path, connectionId: ws.connectionId ?? null }
      },
      resolveTerminalWorkspaceLaunchScope: async (selector: string) => {
        const id = selector.startsWith('id:') ? selector.slice(3) : selector
        const ws = workspaces[id]
        if (!ws) {
          throw new Error(`unknown workspace ${selector}`)
        }
        return {
          id,
          repoId: ws.repoId,
          path: ws.path,
          connectionId: ws.connectionId ?? null,
          repo: store.getRepo(ws.repoId) ?? makeRepo(ws.repoId, ws.path),
          folderWorkspace: null
        }
      },
      getResolvedWorktreeMap: async () =>
        new Map(
          Object.entries(workspaces).map(([id, ws]) => [
            id,
            { id, repoId: ws.repoId, path: ws.path, connectionId: ws.connectionId ?? null }
          ])
        ),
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

    const ref = writeTerminalScrollbackSnapshotSync({
      tabId: tabRef,
      leafId: LEAF_3,
      buffer: make260Lines('ref-file'),
      storage: { snapshotRoot }
    })
    expect(ref).toBeTruthy()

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

  it('restores parked history after moving a workspace and a project to separate windows while leaving untouched siblings intact', async () => {
    const repo1Path = join(tempDir, 'repo-001')
    const feat3Path = join(tempDir, 'repo-001-feat-0003')
    const repo2Path = join(tempDir, 'repo-002')
    const repo2Feat1Path = join(tempDir, 'repo-002-feat-0001')
    for (const p of [repo1Path, feat3Path, repo2Path, repo2Feat1Path]) {
      mkdirSync(p, { recursive: true })
    }
    const wtFeat3 = `repo-1::${feat3Path}`
    const wtRepo2Main = `repo-2::${repo2Path}`
    const wtRepo2Feat1 = `repo-2::${repo2Feat1Path}`

    const session: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: {
        [wtFeat3]: [makeTerminalTab('tab-feat3', wtFeat3)],
        [wtRepo2Main]: [makeTerminalTab('tab-r2-main', wtRepo2Main)],
        [wtRepo2Feat1]: [makeTerminalTab('tab-r2-feat1', wtRepo2Feat1)]
      },
      terminalLayoutsByTabId: {
        'tab-feat3': makeLeafLayout(LEAF_1),
        'tab-r2-main': makeLeafLayout(LEAF_2),
        'tab-r2-feat1': makeLeafLayout(LEAF_3)
      },
      localOnlyScrollbackByTabId: {
        'tab-feat3': { [LEAF_1]: make260Lines('feat3') },
        'tab-r2-main': { [LEAF_2]: make260Lines('r2-main') },
        'tab-r2-feat1': { [LEAF_3]: make260Lines('r2-feat1-untouched') }
      }
    }

    const store = openSeededStore(
      [makeRepo('repo-1', repo1Path), makeRepo('repo-2', repo2Path)],
      session
    )
    const liveWindows = new Set<string>([MAIN_WINDOW_KEY])
    const basePorts = createNoopWindowOwnershipPorts()
    const ownership = new WindowOwnershipService({
      ...basePorts,
      windows: {
        ...basePorts.windows,
        isLive: (key) => liveWindows.has(key),
        isReady: (key) => liveWindows.has(key),
        openWindow: (request) => {
          liveWindows.add(request.windowKey)
          return true
        },
        closeWindow: (key) => {
          liveWindows.delete(key)
        },
        waitUntilReady: async () => true,
        requestRelease: async (_key, req) => ({ transferId: req.transferId, heldInput: {} }),
        listRegisteredWindowKeys: () => [...liveWindows]
      },
      catalog: {
        ...basePorts.catalog,
        hasProject: (_hostId, repoId) => repoId === 'repo-1' || repoId === 'repo-2',
        findWorkspaceRow: () => ({ exists: true, isArchived: false }),
        getMembershipInput: () => ({
          rows: [
            membershipRow(`repo-1::${repo1Path}`, 'repo-1'),
            membershipRow(wtFeat3, 'repo-1'),
            membershipRow(wtRepo2Main, 'repo-2'),
            membershipRow(wtRepo2Feat1, 'repo-2')
          ]
        })
      }
    })
    const wsClaim = await ownership.claim(
      { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: wtFeat3 },
      'new-window',
      { cause: 'user' }
    )
    const projClaim = await ownership.claim(
      { kind: 'project', hostId: LOCAL_EXECUTION_HOST_ID, repoId: 'repo-2' },
      'new-window',
      { cause: 'user' }
    )
    expect(wsClaim).toMatchObject({ ok: true })
    expect(projClaim).toMatchObject({ ok: true })
    if (!wsClaim.ok || !projClaim.ok) {
      throw new Error('expected claims to succeed')
    }
    expect(ownership.ownerOf(workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, wtFeat3))).toBe(
      wsClaim.windowKey
    )
    expect(ownership.ownerOf(workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, wtRepo2Main))).toBe(
      projClaim.windowKey
    )
    expect(ownership.ownerOf(workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'other'))).toBe(
      MAIN_WINDOW_KEY
    )

    const { runtime } = setupRuntimeWithDaemonHistory(store, {
      [wtFeat3]: { repoId: 'repo-1', path: feat3Path },
      [wtRepo2Main]: { repoId: 'repo-2', path: repo2Path },
      [wtRepo2Feat1]: { repoId: 'repo-2', path: repo2Feat1Path }
    })

    const startedFeat3 = await runtime.ensureRestoredPaneStarted({
      worktreeId: wtFeat3,
      tabId: 'tab-feat3',
      leafId: LEAF_1
    })
    const startedRepo2Main = await runtime.ensureRestoredPaneStarted({
      worktreeId: wtRepo2Main,
      tabId: 'tab-r2-main',
      leafId: LEAF_2
    })

    const reader = new HistoryReader(historyDir)
    const feat3Restore = await reader.detectColdRestore(startedFeat3!.id)
    const repo2Restore = await reader.detectColdRestore(startedRepo2Main!.id)
    expect(countMarkers(feat3Restore?.snapshotAnsi ?? '')).toBe(260)
    expect(countMarkers(repo2Restore?.snapshotAnsi ?? '')).toBe(260)

    store.flushOrThrow()
    expect(store.getWorkspaceSession().localOnlyScrollbackByTabId?.['tab-r2-feat1']).toEqual({
      [LEAF_3]: make260Lines('r2-feat1-untouched')
    })
  })

  it('installs every parked leaf of a split tab on first activation so the second leaf still restores after prune and restart', async () => {
    const repoPath = join(tempDir, 'repo-split')
    mkdirSync(repoPath, { recursive: true })
    const wt = `repo-split::${repoPath}`
    const tabId = 'tab-split'

    const refB = writeTerminalScrollbackSnapshotSync({
      tabId,
      leafId: LEAF_2,
      buffer: make260Lines('split-leaf-b'),
      storage: { snapshotRoot }
    })
    const session: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: { [wt]: [makeTerminalTab(tabId, wt)] },
      terminalLayoutsByTabId: {
        [tabId]: {
          root: {
            type: 'split',
            direction: 'vertical',
            first: { type: 'leaf', leafId: LEAF_1 },
            second: { type: 'leaf', leafId: LEAF_2 },
            ratio: 0.5
          },
          activeLeafId: LEAF_1,
          expandedLeafId: null,
          scrollbackRefsByLeafId: { [LEAF_2]: refB! }
        }
      },
      localOnlyScrollbackByTabId: {
        [tabId]: { [LEAF_1]: make260Lines('split-leaf-a') }
      }
    }

    const store1 = openSeededStore([makeRepo('repo-split', repoPath)], session)
    const rt1 = setupRuntimeWithDaemonHistory(store1, {
      [wt]: { repoId: 'repo-split', path: repoPath }
    })

    const startedA = await rt1.runtime.ensureRestoredPaneStarted({
      worktreeId: wt,
      tabId,
      leafId: LEAF_1
    })
    expect(startedA?.id).toBe(movedPaneHistorySessionId(wt, makePaneKey(tabId, LEAF_1)))
    // Next save prunes the entire tab's parked records once leaf A binds.
    store1.setWorkspaceSession(store1.getWorkspaceSession())
    store1.flushOrThrow()
    expect(store1.getWorkspaceSession().localOnlyScrollbackByTabId?.[tabId]).toBeUndefined()
    expect(
      store1.getWorkspaceSession().terminalLayoutsByTabId[tabId]?.scrollbackRefsByLeafId
    ).toBeUndefined()
    await closeTestStores()

    // App restarts before leaf B has ever activated.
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
    const restoredA = await reader.detectColdRestore(startedA!.id)
    const restoredB = await reader.detectColdRestore(expectedB)
    expect(countMarkers(restoredA?.snapshotAnsi ?? '')).toBe(260)
    expect(countMarkers(restoredB?.snapshotAnsi ?? '')).toBe(260)
    expect(restoredB!.snapshotAnsi).toContain('split-leaf-b line-259')
  })

  it('survives crash before bind and app restart between start and first paint with zero doubling and zero loss', async () => {
    const repoPath = join(tempDir, 'repo-restart')
    mkdirSync(repoPath, { recursive: true })
    const wt = `repo-restart::${repoPath}`
    const tabId = 'tab-restart'

    const session: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: { [wt]: [makeTerminalTab(tabId, wt)] },
      terminalLayoutsByTabId: { [tabId]: makeLeafLayout(LEAF_1) },
      localOnlyScrollbackByTabId: {
        [tabId]: { [LEAF_1]: make260Lines('restart-once') }
      }
    }

    // 1. Crash before bind leaves the parked record intact; retry restores once (260, never 520).
    const store1 = openSeededStore([makeRepo('repo-restart', repoPath)], session)
    const rt1 = setupRuntimeWithDaemonHistory(
      store1,
      { [wt]: { repoId: 'repo-restart', path: repoPath } },
      { failSpawnOnce: true }
    )
    await expect(
      rt1.runtime.ensureRestoredPaneStarted({ worktreeId: wt, tabId, leafId: LEAF_1 })
    ).rejects.toThrow('simulated_crash_before_bind')
    store1.flushOrThrow()
    expect(store1.getWorkspaceSession().localOnlyScrollbackByTabId?.[tabId]?.[LEAF_1]).toBe(
      make260Lines('restart-once')
    )

    const started = await rt1.runtime.ensureRestoredPaneStarted({
      worktreeId: wt,
      tabId,
      leafId: LEAF_1
    })
    const expectedId = movedPaneHistorySessionId(wt, makePaneKey(tabId, LEAF_1))
    expect(started?.id).toBe(expectedId)
    expect(countMarkers(rt1.daemonSeededBySessionId.get(expectedId) ?? '')).toBe(260)
    store1.flushOrThrow()
    await closeTestStores()

    // 2. App restarts before the window ever painted: reopening store keeps bound derivedId and restores 260 once.
    const store2 = createStore()
    const rt2 = setupRuntimeWithDaemonHistory(store2, {
      [wt]: { repoId: 'repo-restart', path: repoPath }
    })
    rt2.daemonSeededBySessionId.set(expectedId, rt1.daemonSeededBySessionId.get(expectedId)!)
    const afterRestart = await rt2.runtime.ensureRestoredPaneStarted({
      worktreeId: wt,
      tabId,
      leafId: LEAF_1
    })
    expect(afterRestart?.id).toBe(expectedId)
    expect(countMarkers(rt2.daemonSeededBySessionId.get(expectedId) ?? '')).toBe(260)

    // And if the daemon also died before restart, the history folder still cold-restores 260 once.
    const restoredAfterDaemonLoss = await new HistoryReader(historyDir).detectColdRestore(
      expectedId
    )
    expect(countMarkers(restoredAfterDaemonLoss?.snapshotAnsi ?? '')).toBe(260)
  })

  it('delivers all 260 lines in a phone/remote subscriber initial multiplex snapshot on phone-only activation', async () => {
    const repoPath = join(tempDir, 'repo-phone')
    mkdirSync(repoPath, { recursive: true })
    const wt = `repo-phone::${repoPath}`
    const tabId = 'tab-phone'

    const session: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: { [wt]: [makeTerminalTab(tabId, wt)] },
      terminalLayoutsByTabId: { [tabId]: makeLeafLayout(LEAF_1) },
      localOnlyScrollbackByTabId: {
        [tabId]: { [LEAF_1]: make260Lines('phone-snap') }
      }
    }

    const store = openSeededStore([makeRepo('repo-phone', repoPath)], session)
    const { runtime } = setupRuntimeWithDaemonHistory(store, {
      [wt]: { repoId: 'repo-phone', path: repoPath }
    })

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
    const afterAck = await degraded.spawn({
      cols: 80,
      rows: 24,
      sessionId: parkedId,
      attachOnly: true
    })
    expect(afterAck.coldRestore).toBeUndefined()

    const sleptSpawn = await degraded.spawn({ cols: 80, rows: 24, sessionId: sleptId })
    expect(countMarkers(sleptSpawn.coldRestore?.scrollback ?? '')).toBe(260)
    expect(sleptSpawn.coldRestore?.scrollback).toContain('degraded-slept line-259')
  })

  it('starts fresh when a snapshot ref file is missing, and fails without pruning on a non-ENOENT install error', async () => {
    const repoPath = join(tempDir, 'repo-errors')
    mkdirSync(repoPath, { recursive: true })
    const wt = `repo-err::${repoPath}`
    const tabMissing = 'tab-missing-ref'
    const tabDenied = 'tab-denied'

    const deniedRef = writeTerminalScrollbackSnapshotSync({
      tabId: tabDenied,
      leafId: LEAF_2,
      buffer: make260Lines('retry-me'),
      storage: { snapshotRoot }
    })
    expect(deniedRef).toBeTruthy()
    const deniedRefPath = join(snapshotRoot, `${deniedRef!}.bin`)

    const session: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: {
        [wt]: [makeTerminalTab(tabMissing, wt), makeTerminalTab(tabDenied, wt)]
      },
      terminalLayoutsByTabId: {
        [tabMissing]: {
          root: { type: 'leaf', leafId: LEAF_1 },
          activeLeafId: LEAF_1,
          expandedLeafId: null,
          scrollbackRefsByLeafId: { [LEAF_1]: 'v1-00000000000000000000000000000000' }
        },
        [tabDenied]: {
          root: { type: 'leaf', leafId: LEAF_2 },
          activeLeafId: LEAF_2,
          expandedLeafId: null,
          scrollbackRefsByLeafId: { [LEAF_2]: deniedRef! }
        }
      }
    }

    const store = openSeededStore([makeRepo('repo-err', repoPath)], session)
    const { runtime } = setupRuntimeWithDaemonHistory(store, {
      [wt]: { repoId: 'repo-err', path: repoPath }
    })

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
        runtime.ensureRestoredPaneStarted({
          worktreeId: wt,
          tabId: tabDenied,
          leafId: LEAF_2
        })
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
})
