import { afterEach, expect, it, vi } from 'vitest'
import type { AgentPhase } from '../../../../shared/agent-status/lifecycle/agent-transitions'
import type {
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { TerminalUsageLimit } from '../../terminal/recovery/terminal-usage-limit'
import { AutomaticPaneMover, type AutomaticPaneMoveDeps } from './automatic-pane-move'
import {
  createClaudeAutomaticTerminalAdapter,
  type AutomaticTerminalRuntime
} from './automatic-terminal-adapters'

afterEach(() => void vi.useRealTimers())

const makePty = (ptyId: string, connected = true): RuntimePtyWorktreeRecord =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal PTY fixture for scan-count contract
  ({
    ptyId,
    worktreeId: 'wt-1',
    connectionId: null,
    isWsl: null,
    wslDistro: null,
    connected
  }) as unknown as RuntimePtyWorktreeRecord

const makePane = (
  ptyId: string,
  paneKey: string,
  sessionId: string
): AutomaticSwitchTerminalPane => ({
  agent: 'claude',
  pty: makePty(ptyId),
  paneKey,
  session: { key: 'session_id', id: sessionId }
})

const restartIfCurrent: AutomaticPaneMoveDeps['restartAgentPaneInPlace'] = async (id, _, current) =>
  (await current()) ? { ok: true, ptyId: `${id}-next` } : { ok: false, reason: 'busy' }

function createMover(deps: AutomaticPaneMoveDeps) {
  const instance = new AutomaticPaneMover(deps)
  return {
    instance,
    movePane: async (...args: Parameters<AutomaticPaneMover['movePane']>) =>
      (await instance.movePane(...args)).moved,
    clearHolderSnapshots: instance.clearHolderSnapshots.bind(instance),
    notePtyExited: instance.notePtyExited.bind(instance)
  }
}

it('scans once per switch across N=50 and N=300 tracked panes while preserving idle and turn-end moves', async () => {
  const runScale = async (totalPanes: number, completions: number) => {
    const ptysById = new Map<string, RuntimePtyWorktreeRecord>()
    const sessionsByPty = new Map<string, string>()
    const phases = new Map<string, AgentPhase>()
    const accounts = new Map<string, string | null | undefined>()
    const panesByKey = new Map<string, AutomaticSwitchTerminalPane>()
    for (let i = 0; i < totalPanes; i += 1) {
      const ptyId = `p-${i}`
      const paneKey = `t:${i}`
      const pty = makePty(ptyId)
      ptysById.set(ptyId, pty)
      sessionsByPty.set(ptyId, `s-${i}`)
      // First 5 panes idle during switch; remaining panes busy until turn end.
      phases.set(paneKey, i < 5 ? 'rest' : 'working')
      accounts.set(ptyId, 'acct-a')
      panesByKey.set(paneKey, {
        agent: 'claude',
        pty,
        paneKey,
        session: {
          key: 'session_id',
          id: `s-${i}`,
          transcriptPath: `/tmp/a/projects/x/s-${i}.jsonl`
        }
      })
    }

    let claudePaneOfCalls = 0
    const claudePaneOf = (pty: RuntimePtyWorktreeRecord) => {
      claudePaneOfCalls += 1
      const id = sessionsByPty.get(pty.ptyId)
      return id
        ? {
            pty,
            session: {
              key: 'session_id' as const,
              id,
              transcriptPath: `/tmp/a/projects/x/${id}.jsonl`
            }
          }
        : null
    }
    const rt: AutomaticTerminalRuntime = {
      ptysById,
      ptyController: () => null,
      restartedClaudePanes: new Map(),
      getClaudeSelectionEpoch: () => 1,
      agyTerminalNotes: new Map(),
      agyPanePlans: () => Promise.resolve(),
      handleByPtyId: new Map(),
      claudeAgentTeams: { holdsHandle: () => false },
      accounts: {
        getClaudeAccountsSnapshot: () => ({
          activeAccountId: 'acct-b',
          accounts: [],
          systemDefaultId: null,
          systemDefaultConfigDir: '/tmp/sys',
          managedConfigDirById: { 'acct-a': '/tmp/a', 'acct-b': '/tmp/b' }
        })
      },
      store: () => ({ getSettings: () => ({ activeClaudeManagedAccountId: 'acct-b' }) }),
      isReattachedPty: () => false,
      getPtyRecordForPaneKey: (key) => panesByKey.get(key)?.pty,
      paneOfPty: (pty) => {
        if (!pty) {
          return { paneKey: null }
        }
        const idx = pty.ptyId.split('-')[1]
        return { paneKey: idx !== undefined ? `t:${idx}` : null }
      },
      listClaudePanes: () => {
        const out: {
          pty: RuntimePtyWorktreeRecord
          session: { key: 'session_id'; id: string; transcriptPath: string } | null
        }[] = []
        for (const pty of ptysById.values()) {
          if (!pty.connected) {
            continue
          }
          const pane = claudePaneOf(pty)
          if (pane) {
            out.push(pane)
          }
        }
        return out
      },
      snapshotAgyHostPtys: () => [],
      claudePaneOf,
      getAgentStatusRowsForPane: () => [],
      getAgentStatusRowsForSessionId: () => [],
      agyTerminalOf: () => null,
      agyInFront: async () => true,
      forgetAgyInvocation: () => {}
    }

    const baseAdapter = createClaudeAutomaticTerminalAdapter(rt)
    let scans = 0
    const adapter: AutomaticSwitchTerminalAdapter = {
      ...baseAdapter,
      panes: async () => {
        scans += 1
        return baseAdapter.panes()
      },
      paneAccount: (pane) => accounts.get(pane.pty.ptyId),
      paneStillMoves: async () => true,
      noteRestarted: (ptyId, acct, ctx) => {
        baseAdapter.noteRestarted?.(ptyId, acct, ctx)
        accounts.set(ptyId, acct)
      }
    }

    const restarted: string[] = []
    const mover = createMover({
      isSwitchingEnabled: () => true,
      phaseOf: (key) => phases.get(key) ?? 'working',
      restartRefusalBeforeStop: () => null,
      restartAgentPaneInPlace: async (ptyId) => {
        restarted.push(ptyId)
        if (ptysById.has(ptyId)) {
          ptysById.set(ptyId, makePty(ptyId, false))
        }
        const nextId = `${ptyId}-next`
        const nextPty = makePty(nextId)
        ptysById.set(nextId, nextPty)
        const sessionId = sessionsByPty.get(ptyId)
        if (sessionId) {
          sessionsByPty.set(nextId, sessionId)
        }
        const idx = ptyId.split('-')[1]
        if (idx !== undefined && sessionId) {
          panesByKey.set(`t:${idx}`, {
            agent: 'claude',
            pty: nextPty,
            paneKey: `t:${idx}`,
            session: {
              key: 'session_id',
              id: sessionId,
              transcriptPath: `/tmp/a/projects/x/${sessionId}.jsonl`
            }
          })
        }
        return { ok: true, ptyId: nextId }
      }
    })

    // #69135 shares the first inventory scan across simultaneous per-pane moves.
    await Promise.all(
      Array.from({ length: 5 }, (_, i) => {
        const paneKey = `t:${i}`
        return mover.movePane('claude', adapter, panesByKey.get(paneKey)!)
      })
    )
    expect(restarted).toHaveLength(5)
    expect(scans).toBe(1)
    expect(claudePaneOfCalls).toBe(totalPanes)

    for (let i = 5; i < 5 + completions; i += 1) {
      const paneKey = `t:${i}`
      phases.set(paneKey, 'done')
      const pane = panesByKey.get(paneKey)!
      expect(await mover.movePane('claude', adapter, pane)).toBe(true)
    }
    expect(restarted).toHaveLength(5 + completions)
    expect(scans).toBe(1)
    // 1 coalesced scan visits all N panes; subsequent movePane calls do zero extra paneForKey lookups.
    expect(claudePaneOfCalls).toBe(totalPanes)
  }

  vi.useFakeTimers()
  await runScale(50, 45)
  await runScale(300, 100)
})

it('rescans once on shared sessions, new ptys, or hook session rows without moving shared panes', async () => {
  const panes = [
    makePane('p1', 't:1', 's-shared'),
    makePane('p2', 't:2', 's-shared'),
    makePane('p3', 't:3', 's-3'),
    makePane('p4', 't:4', 's-4'),
    makePane('p5', 't:5', 's-5')
  ]
  const livePtyIds = new Set(panes.map((p) => p.pty.ptyId))
  const rowPaneKeysBySession = new Map<string, string[]>()
  const phases = new Map<string, AgentPhase>(panes.map((p) => [p.paneKey, 'working']))
  const accounts = new Map<string, string | null | undefined>(
    panes.map((p) => [p.pty.ptyId, 'acct-a'])
  )
  let scans = 0
  let ptyIdTraversals = 0
  let switchingEnabled = true
  const adapter: AutomaticSwitchTerminalAdapter = {
    agents: ['claude'],
    resumes: true,
    hostAccount: () => 'acct-b',
    paneForKey: (key) => panes.find((p) => p.paneKey === key) ?? null,
    ptyIds: () => {
      ptyIdTraversals += 1
      return livePtyIds
    },
    sessionRowPaneKeys: (id) => rowPaneKeysBySession.get(id) ?? [],
    panes: async () => {
      scans += 1
      return panes
    },
    paneAccount: (pane) => accounts.get(pane.pty.ptyId),
    noteRestarted: (ptyId, acct, ctx) => {
      if (ctx?.previousPtyId) {
        livePtyIds.delete(ctx.previousPtyId)
      }
      livePtyIds.add(ptyId)
      accounts.set(ptyId, acct)
    }
  }
  const restarted: string[] = []
  const mover = createMover({
    isSwitchingEnabled: () => switchingEnabled,
    phaseOf: (key) => phases.get(key) ?? 'working',
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: async (ptyId) => {
      restarted.push(ptyId)
      return { ok: true, ptyId: `${ptyId}-next` }
    }
  })

  // First shared-session refusal performs one cold scan; repeated refusals confirm in O(1) via paneForKey.
  phases.set('t:1', 'done')
  expect(await mover.movePane('claude', adapter, panes[0])).toBe(false)
  expect(scans).toBe(1)
  const traversalsBeforeRefusals = ptyIdTraversals
  for (let i = 0; i < 100; i += 1) {
    expect(await mover.movePane('claude', adapter, panes[0])).toBe(false)
  }
  expect(scans).toBe(1)
  expect(ptyIdTraversals).toBe(traversalsBeforeRefusals)
  expect(restarted).toEqual([])

  // Closing the second holder lets the remaining pane move on its next turn end.
  panes.splice(1, 1)
  livePtyIds.delete('p2')
  expect(await mover.movePane('claude', adapter, panes[0])).toBe(true)
  expect(scans).toBe(2)
  expect(restarted).toEqual(['p1'])

  // A new pty opens after the switch sharing s-3: exactly one rescan, p3 does not move.
  const intruder = makePane('p-new', 't:new', 's-3')
  panes.push(intruder)
  livePtyIds.add('p-new')
  phases.set('t:3', 'done')
  expect(await mover.movePane('claude', adapter, panes[1])).toBe(false)
  expect(scans).toBe(3)

  const p6 = makePane('p6', 't:6', 's-6')
  panes.push(p6)
  livePtyIds.add('p6')
  accounts.set('p6', 'acct-a')

  // A hook moves an existing pane onto s-4: exactly one rescan, p4 does not move.
  rowPaneKeysBySession.set('s-4', ['t:hook'])
  panes.push(makePane('p-hook', 't:hook', 's-4'))
  phases.set('t:4', 'done')
  expect(await mover.movePane('claude', adapter, panes[2])).toBe(false)
  expect(scans).toBe(4)

  // Unshared pane p5 moves using the refreshed snapshot with zero extra rescans.
  phases.set('t:5', 'done')
  expect(await mover.movePane('claude', adapter, panes[3])).toBe(true)
  expect(scans).toBe(4)
  expect(restarted).toEqual(['p1', 'p5'])

  // Disabling switching through TerminalUsageLimit.observe drops the live snapshot; re-enabling
  // rescans even for an already-cached pane.
  const limit = new TerminalUsageLimit({
    isSwitchingEnabled: () => switchingEnabled,
    adapters: () => new Map(),
    paneMover: () => mover.instance,
    hostLaunchHome: async () => ({ variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/a' }),
    readHookRow: () => null,
    phaseOf: () => 'done',
    readCooldowns: () => undefined,
    now: () => 0
  })
  // Observe once while enabled so TerminalUsageLimit tracks that switching was active.
  limit.observe({
    kind: 'moved',
    paneKey: 't:5',
    workspace: { worktreeId: 'wt-1', sshHostId: null },
    from: 'working',
    to: 'done',
    at: 1,
    transition: null
  })
  switchingEnabled = false
  limit.observe({
    kind: 'moved',
    paneKey: 't:5',
    workspace: { worktreeId: 'wt-1', sshHostId: null },
    from: 'working',
    to: 'done',
    at: 2,
    transition: null
  })
  switchingEnabled = true
  phases.set('t:6', 'done')
  expect(await mover.movePane('claude', adapter, p6)).toBe(true)
  expect(scans).toBe(5)

  // Retiring every PTY in the snapshot drops it so the next movePane rescans cleanly.
  for (const id of livePtyIds) {
    mover.notePtyExited(id)
  }
  const p7 = makePane('p7', 't:7', 's-7')
  panes.push(p7)
  livePtyIds.add('p7')
  accounts.set('p7', 'acct-a')
  phases.set('t:7', 'done')
  expect(await mover.movePane('claude', adapter, p7)).toBe(true)
  expect(scans).toBe(6)
})

it('fails closed and rescans when optional live guards are absent on an adapter', async () => {
  const panes = [makePane('p1', 't:1', 's-1')]
  let phase: AgentPhase = 'working'
  let scans = 0
  const adapter: AutomaticSwitchTerminalAdapter = {
    agents: ['claude'],
    resumes: true,
    hostAccount: () => 'acct-b',
    panes: async () => {
      scans += 1
      return panes
    },
    paneAccount: () => 'acct-a'
  }
  const mover = createMover({
    isSwitchingEnabled: () => true,
    phaseOf: () => phase,
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: restartIfCurrent
  })
  phase = 'done'
  expect(await mover.movePane('claude', adapter, panes[0])).toBe(true)
  expect(scans).toBe(1)

  // A second pane shares s-1 after the switch; without live guards, movePane must rescan and refuse.
  panes.push(makePane('p2', 't:2', 's-1'))
  expect(await mover.movePane('claude', adapter, panes[0])).toBe(false)
  expect(scans).toBe(2)
})

it('prunes stale shared-holder keys in O(1) amortized and drops pending scans cleared or retired mid-flight', async () => {
  const panes = Array.from({ length: 100 }, (_, i) => makePane(`p-${i}`, `t:${i}`, 's-shared'))
  const byKey = new Map(panes.map((p) => [p.paneKey, p]))
  const livePtyIds = new Set(panes.map((p) => p.pty.ptyId))
  let lookups = 0
  let scans = 0
  const adapter: AutomaticSwitchTerminalAdapter = {
    agents: ['claude'],
    resumes: true,
    hostAccount: () => 'acct-b',
    ptyIds: () => livePtyIds,
    sessionRowPaneKeys: () => [],
    paneForKey: (key) => {
      lookups += 1
      return byKey.get(key) ?? null
    },
    panes: async () => {
      scans += 1
      return panes
    },
    paneAccount: () => 'acct-a'
  }
  const mover = createMover({
    isSwitchingEnabled: () => true,
    phaseOf: () => 'done',
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: restartIfCurrent
  })
  // Warm snapshot via first refusal, then prune stale keys in O(1) amortized.
  expect(await mover.movePane('claude', adapter, panes[0])).toBe(false)
  for (let i = 1; i < 99; i += 1) {
    byKey.set(`t:${i}`, makePane(`p-${i}`, `t:${i}`, `other-${i}`))
  }
  lookups = 0
  const scansBefore = scans
  for (let i = 0; i < 100; i += 1) {
    expect(await mover.movePane('claude', adapter, panes[0])).toBe(false)
  }
  expect(scans).toBe(scansBefore)
  // Refusal 1 prunes t:1..t:98 once; refusals 2..100 visit only t:99 (298 lookups total, not 10,000).
  expect(lookups).toBeLessThan(350)

  // Pending scan cleared mid-flight does not resurrect a stale snapshot (even for a pane in that scan).
  const lone = makePane('p-lone', 't:lone', 's-lone')
  let resolveClearGate!: () => void
  const clearGatedAdapter: AutomaticSwitchTerminalAdapter = {
    ...adapter,
    ptyIds: () => [lone.pty.ptyId],
    panes: async () => {
      scans += 1
      await new Promise<void>((resolve) => {
        resolveClearGate = resolve
      })
      return [lone]
    }
  }
  const pendingClear = mover.movePane('antigravity', clearGatedAdapter, lone)
  await Promise.resolve()
  mover.clearHolderSnapshots('antigravity')
  resolveClearGate()
  await pendingClear
  const scansAfterClear = scans
  expect(
    await mover.movePane(
      'antigravity',
      {
        ...adapter,
        ptyIds: () => [lone.pty.ptyId],
        panes: async () => {
          scans += 1
          return [lone]
        }
      },
      lone
    )
  ).toBe(true)
  expect(scans).toBe(scansAfterClear + 1)

  // Pending scan replays mid-flight PTY retirement: peer B exits during scan, so surviving pane A
  // is installed as sole holder and moves with zero extra rescans.
  const survivorA = makePane('p-surv-a', 't:surv-a', 's-pair')
  const exitingB = makePane('p-exit-b', 't:exit-b', 's-pair')
  let resolveExitGate!: () => void
  const exitGatedAdapter: AutomaticSwitchTerminalAdapter = {
    ...adapter,
    ptyIds: () => [survivorA.pty.ptyId, exitingB.pty.ptyId],
    paneStillMoves: () => false,
    panes: async () => {
      scans += 1
      await new Promise<void>((resolve) => {
        resolveExitGate = resolve
      })
      return [survivorA, exitingB]
    }
  }
  const pendingExit = mover.movePane('antigravity', exitGatedAdapter, survivorA)
  await Promise.resolve()
  mover.notePtyExited(exitingB.pty.ptyId)
  resolveExitGate()
  await pendingExit
  const scansAfterExit = scans
  expect(
    await mover.movePane(
      'antigravity',
      {
        ...adapter,
        ptyIds: () => [survivorA.pty.ptyId],
        paneForKey: (key) => (key === survivorA.paneKey ? survivorA : null),
        panes: async () => {
          scans += 1
          return [survivorA]
        }
      },
      survivorA
    )
  ).toBe(true)
  expect(scans).toBe(scansAfterExit)
})
