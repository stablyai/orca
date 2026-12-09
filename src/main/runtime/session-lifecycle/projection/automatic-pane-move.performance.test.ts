import { expect, it, vi } from 'vitest'
import type { AgentPhase } from '../../../../shared/agent-status/lifecycle/agent-transitions'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type {
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { AutomaticPaneMover } from './automatic-pane-move'
import {
  createClaudeAutomaticTerminalAdapter,
  type AutomaticTerminalRuntime
} from './automatic-terminal-adapters'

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
      store: () => ({ getSettings: () => ({ activeClaudeAccountId: 'acct-b' }) }),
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
    const mover = new AutomaticPaneMover({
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

    await mover.moveAfterSwitch('claude', adapter, 'acct-a')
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
    // 1 scan visits all N panes; each movePane calls paneForKey once for itself (O(N + K), not O(N * K)).
    expect(claudePaneOfCalls).toBe(totalPanes + completions)
  }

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
  const adapter: AutomaticSwitchTerminalAdapter = {
    agents: ['claude'],
    resumes: true,
    hostAccount: () => 'acct-b',
    ptyIds: () => livePtyIds,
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
  const mover = new AutomaticPaneMover({
    isSwitchingEnabled: () => true,
    phaseOf: (key) => phases.get(key) ?? 'working',
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: async (ptyId) => {
      restarted.push(ptyId)
      return { ok: true, ptyId: `${ptyId}-next` }
    }
  })

  await mover.moveAfterSwitch('claude', adapter, 'acct-a')
  expect(scans).toBe(1)

  // Shared session: rescans to confirm, still refuses to move.
  phases.set('t:1', 'done')
  expect(await mover.movePane('claude', adapter, panes[0])).toBe(false)
  expect(scans).toBe(2)
  expect(restarted).toEqual([])

  // Closing the second holder lets the remaining pane move on its next turn end.
  panes.splice(1, 1)
  livePtyIds.delete('p2')
  expect(await mover.movePane('claude', adapter, panes[0])).toBe(true)
  expect(scans).toBe(3)
  expect(restarted).toEqual(['p1'])

  // A new pty opens after the switch sharing s-3: exactly one rescan, p3 does not move.
  const intruder = makePane('p-new', 't:new', 's-3')
  panes.push(intruder)
  livePtyIds.add('p-new')
  phases.set('t:3', 'done')
  expect(await mover.movePane('claude', adapter, panes[1])).toBe(false)
  expect(scans).toBe(4)

  // A hook moves an existing pane onto s-4: exactly one rescan, p4 does not move.
  const hookRow = {
    agentType: 'claude',
    paneKey: 't:hook',
    providerSession: { key: 'session_id', id: 's-4' }
  } as AgentStatusIpcPayload
  rowPaneKeysBySession.set('s-4', [hookRow.paneKey])
  panes.push(makePane('p-hook', hookRow.paneKey, 's-4'))
  phases.set('t:4', 'done')
  expect(await mover.movePane('claude', adapter, panes[2])).toBe(false)
  expect(scans).toBe(5)

  // Unshared pane p5 moves using the refreshed snapshot with zero extra rescans.
  phases.set('t:5', 'done')
  expect(await mover.movePane('claude', adapter, panes[3])).toBe(true)
  expect(scans).toBe(5)
  expect(restarted).toEqual(['p1', 'p5'])

  // Turning off switching drops the snapshot; re-enabling rescans cleanly.
  const enabled = vi.fn(() => false)
  const mover2 = new AutomaticPaneMover({
    isSwitchingEnabled: enabled,
    phaseOf: () => 'done',
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: async (ptyId) => ({ ok: true, ptyId: `${ptyId}-next` })
  })
  expect(await mover2.movePane('claude', adapter, panes[3])).toBe(false)
  expect(scans).toBe(5)
})
