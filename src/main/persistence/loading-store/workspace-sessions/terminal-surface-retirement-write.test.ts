import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { rowShareRef } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-slice'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { hasPendingSessionPatchDeltaFor } from '../../../../shared/workspace-layout/persistence/workspace-layout-session-refs-cache'
import {
  buildFreshSessionRefsForSession,
  cachedSessionRefsForSession
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load-ties'
import { retireTerminalSurfaceFromPersistence } from '../../../runtime/terminal/surface/mobile-session-terminal-persistence-retirement'
import type { RetiredTerminalSurface } from '../../../runtime/terminal/surface/mobile-session-terminal-retirement'
import {
  forgetClosedPaneOfExit,
  type ClosedPaneOfExit
} from '../../../runtime/terminal/lifecycle/closed-pane-of-exited-pty'
import { RUNTIME_PARTITION_TOPOLOGY_FENCE_MS } from './runtime-partition-topology-fence'
import {
  closeTestStores,
  createStore,
  readPersistedStateJson,
  testState
} from '../../persistence-test-harness'
import {
  addTerminal,
  fleet,
  key,
  leaf
} from '../../terminal-topology/pane-admission/pane-admission-slice.test-fixture'

const HOSTS = ['local', 'ssh:host-1', 'runtime:env-1'] as const
type Host = (typeof HOSTS)[number]

function random(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

type Pane = {
  worktreeId: string
  tabId: string
  leafId: string
  ptyId: string
  incarnationId: string
}

/** The fleet plus random split tabs with bound terminals, chat panes, local-only scrollback and closed panes. */
function seed(next: () => number): { session: WorkspaceSessionState; panes: Pane[] } {
  const session = fleet()
  session.closedTerminalTabTombstonesByTabId = {
    'closed-tab': { closedAt: 1_700_000_000_000, worktreeId: key(5) }
  }
  session.terminalTopologyRevisionByRepoId = { 'repo-1': 3 }
  session.localOnlyScrollbackByTabId = {}
  session.closedTerminalPanesByPaneKey = {}
  const panes: Pane[] = []
  let n = 1000
  for (let w = 60; w < 66; w++) {
    const worktreeId = key(w)
    const tabIds: string[] = []
    for (let t = 0; t < 1 + Math.floor(next() * 3); t++) {
      const tabId = `r${w}-${t}`
      const leafIds = Array.from({ length: 1 + Math.floor(next() * 2) }, () => leaf(n++))
      addTerminal(session, worktreeId, tabId, leafIds, { groupId: `g${w}` })
      const layout = session.terminalLayoutsByTabId[tabId]!
      for (const leafId of leafIds) {
        const pane = {
          worktreeId,
          tabId,
          leafId,
          ptyId: `pty-${leafId}`,
          incarnationId: `inc-${leafId}`
        }
        panes.push(pane)
        layout.ptyIdsByLeafId![leafId] = pane.ptyId
        session.terminalPtyIncarnationsByPaneKey![`${tabId}:${leafId}`] = pane.incarnationId
        if (next() < 0.3) {
          session.closedTerminalPanesByPaneKey[`${tabId}:${leafId}`] = {
            ptyId: pane.ptyId,
            incarnationId: pane.incarnationId,
            worktreeId,
            closedAt: 1_700_000_000_000
          }
        }
      }
      session.tabsByWorktree[worktreeId]!.at(-1)!.ptyId = layout.ptyIdsByLeafId![leafIds[0]!]!
      if (next() < 0.4) {
        layout.chatLeafId = leafIds.at(-1)
      }
      if (next() < 0.4) {
        session.localOnlyScrollbackByTabId[tabId] = Object.fromEntries(
          leafIds.map((leafId) => [leafId, `scrollback ${leafId}`])
        )
      }
      tabIds.push(tabId)
    }
    session.tabGroups![worktreeId] = [
      { id: `g${w}`, worktreeId, activeTabId: tabIds[0]!, tabOrder: tabIds }
    ]
    session.tabGroupLayouts![worktreeId] = { type: 'leaf', groupId: `g${w}` }
    session.activeTabIdByWorktree = {
      ...session.activeTabIdByWorktree,
      [worktreeId]: tabIds.at(-1)!
    }
    session.remoteSessionIdsByTabId = {
      ...session.remoteSessionIdsByTabId,
      [tabIds[0]!]: session.tabsByWorktree[worktreeId]![0]!.ptyId!
    }
  }
  return { session, panes }
}

type Exit = { surface: RetiredTerminalSurface; closedPane?: ClosedPaneOfExit }

function exits(next: () => number, panes: readonly Pane[], count: number): Exit[] {
  return Array.from({ length: count }, () => {
    const pane = panes[Math.floor(next() * panes.length)]!
    const roll = next()
    const surface = {
      worktreeId: pane.worktreeId,
      parentTabId: pane.tabId,
      leafId: pane.leafId,
      ptyId: pane.ptyId,
      // An older incarnation retires nothing; an absent one is a legacy exit.
      incarnationId: roll < 0.15 ? 'stale' : roll < 0.3 ? undefined : pane.incarnationId
    }
    return next() < 0.5
      ? {
          surface,
          closedPane: {
            tabId: pane.tabId,
            paneKey: `${pane.tabId}:${pane.leafId}`,
            ptyId: pane.ptyId,
            incarnationId: pane.incarnationId
          }
        }
      : { surface }
  })
}

/** As stageTerminalSurfaceRetirements retires one surface. */
function retirementOf({ surface, closedPane }: Exit) {
  return (session: WorkspaceSessionState): WorkspaceSessionState => {
    const retired = retireTerminalSurfaceFromPersistence(session, surface)
    return retired !== session && closedPane?.paneKey === `${surface.parentTabId}:${surface.leafId}`
      ? forgetClosedPaneOfExit(retired, closedPane)
      : retired
  }
}

const json = <T>(value: T): T => JSON.parse(JSON.stringify(value))

function run(write: 'whole' | 'retirement', seedNumber: number) {
  testState.dir = mkdtempSync(join(tmpdir(), `orca-retire-${write}-`))
  const next = random(seedNumber)
  const { session, panes } = seed(next)
  const steps = exits(next, panes, 24)
  const store = createStore()
  for (const host of HOSTS) {
    store.setWorkspaceSession(structuredClone(session), host)
  }
  const live: unknown[] = []
  let changed = 0
  let deltaMissing = 0
  for (const exit of steps) {
    for (const host of HOSTS) {
      const written = {
        workspaces: new Set([exit.surface.worktreeId]),
        refs: new Set([rowShareRef(exit.surface.parentTabId)])
      }
      const retire = retirementOf(exit)
      const before = store.getWorkspaceSession(host)
      if (write === 'retirement') {
        store.retireTerminalSurfaceRows(retire, written, host)
      } else {
        const after = retire(before)
        if (after !== before) {
          store.setWorkspaceSession(after, host, written)
        }
      }
      const stored = store.getWorkspaceSession(host)
      if (stored !== before) {
        changed += 1
        // Readers can patch their row-sharing index from this write instead of rescanning.
        deltaMissing += ORCA_LAYOUT_OWNER_IS_MAIN && !hasPendingSessionPatchDeltaFor(stored) ? 1 : 0
      }
      live.push(json(store.getWorkspaceSession(host)))
    }
  }
  const lineage = HOSTS.map((host) => {
    const stored = store.getWorkspaceSession(host)
    const cached = cachedSessionRefsForSession(stored, host)
    return {
      cached: cached && [...cached.refs.entries()].sort(),
      fresh: buildFreshSessionRefsForSession(stored)
    }
  })
  store.flushOrThrow()
  const saved = JSON.parse(readPersistedStateJson())
  return {
    dir: testState.dir,
    live,
    changed,
    deltaMissing,
    lineage,
    saved: HOSTS.map((host: Host) =>
      host === 'local' ? saved.workspaceSession : saved.workspaceSessionsByHostId[host]
    )
  }
}

describe('retireTerminalSurfaceRows', () => {
  const dirs: string[] = []
  afterEach(async () => {
    vi.restoreAllMocks()
    await closeTestStores()
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it.each([1, 2, 3, 4, 5, 6])(
    'stores and saves what a whole-session write does (seed %i)',
    async (seedNumber) => {
      const whole = run('whole', seedNumber)
      dirs.push(whole.dir)
      await closeTestStores()
      const retirement = run('retirement', seedNumber)
      dirs.push(retirement.dir)

      expect(retirement.live).toEqual(whole.live)
      expect(retirement.saved).toEqual(whole.saved)
      expect(whole.saved).toEqual(whole.live.slice(-HOSTS.length))
      // A parity of no-ops would prove nothing.
      expect(whole.changed).toBeGreaterThan(HOSTS.length * 4)
      expect(retirement.deltaMissing).toBe(0)
      if (ORCA_LAYOUT_OWNER_IS_MAIN) {
        // Every partition keeps its incremental row-sharing index instead of a full rescan.
        for (const { cached, fresh } of retirement.lineage) {
          expect(cached).toEqual([...fresh!.entries()].sort())
        }
      }
    }
  )

  it("keeps a paired server's retired terminal gone when a window save from before the exit lands", () => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-retire-runtime-fence-'))
    dirs.push(testState.dir)
    const host = 'runtime:env-1'
    const { session } = seed(random(7))
    const store = createStore()
    store.setWorkspaceSession(session, host)
    // Past the fence the seed write opened, so only the exit can fence the repo.
    const later = performance.now() + RUNTIME_PARTITION_TOPOLOGY_FENCE_MS + 1_000
    vi.spyOn(performance, 'now').mockReturnValue(later)
    // Window saves on a paired server carry no topology revisions.
    const { terminalTopologyRevisionByRepoId: _revisions, ...staleWindowSave } =
      store.getWorkspaceSession(host)
    const tab = 'r60-0'
    const layout = staleWindowSave.terminalLayoutsByTabId[tab]!
    const retired = Object.keys(layout.ptyIdsByLeafId ?? {})

    for (const leafId of retired) {
      store.retireTerminalSurfaceRows(
        retirementOf({
          surface: {
            worktreeId: key(60),
            parentTabId: tab,
            leafId,
            ptyId: layout.ptyIdsByLeafId![leafId]!,
            incarnationId: `inc-${leafId}`
          }
        }),
        { workspaces: new Set([key(60)]), refs: new Set([rowShareRef(tab)]) },
        host
      )
    }
    expect(store.getWorkspaceSession(host).terminalLayoutsByTabId[tab]).toBeUndefined()

    store.setWorkspaceSession(staleWindowSave as WorkspaceSessionState, host)

    const after = store.getWorkspaceSession(host)
    expect(after.terminalLayoutsByTabId[tab]).toBeUndefined()
    expect(after.tabsByWorktree[key(60)]?.some((row) => row.id === tab)).toBe(false)
  })
})
