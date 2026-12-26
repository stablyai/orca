import { describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentPaneChange } from '../../../agent-hooks/observations/agent-transition-detector'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchResult,
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { readWorkerPresence } from '../../orchestration/db/worker-presence/worker-presence-store'
import { TerminalWorkerTurnStops } from '../../orchestration/workers/turn-stops/terminal-worker-turn-stops'
import { startUnrefTimeout } from '#shared/timers/unref-timeout'
import { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'
import { createClaudeAutomaticTerminalAdapter } from '../../session-lifecycle/projection/automatic-terminal-adapters'
import { AgentTerminalLaunches } from '../launch/agent-terminal-launches'
import {
  makeMockRuntime,
  makePty,
  makeRow,
  movedToDone,
  NOW,
  PANE_KEY,
  PTY_ID
} from './terminal-usage-limit.test-fixture'
import { TerminalUsageLimit } from './terminal-usage-limit'

function makeClaudeHarness(options?: {
  row?: AgentStatusIpcPayload | null
  switchingEnabled?: boolean
  continuesAfterLimit?: boolean
  after?: number
  hostAccount?: string | null
  paneAccount?: string | null | undefined
  cooldowns?: Record<string, number>
  cannotFollow?: boolean
  followup?: { deliver: (handle: string) => Promise<boolean>; adopted?: boolean }
  replacementRow?: () => AgentStatusIpcPayload | null
  laterPaneRestart?: Promise<void>
  switchImpl?: (
    cuts: readonly AutomaticAccountSwitchCut[]
  ) => Promise<AutomaticAccountSwitchResult | undefined>
}) {
  let hostAccount = options?.hostAccount !== undefined ? options.hostAccount : 'acc-a'
  const paneAccount = options && 'paneAccount' in options ? options.paneAccount : 'acc-a'
  const pty = makePty()
  const row = options && 'row' in options ? options.row : makeRow()
  const pane: AutomaticSwitchTerminalPane = {
    agent: 'claude',
    pty,
    paneKey: PANE_KEY,
    session: { key: 'session_id', id: 'sess-1', transcriptPath: '/tmp/a/projects/x/sess-1.jsonl' },
    ...(options?.cannotFollow ? { cannotFollow: true } : {})
  }
  let currentPane = pane
  let currentPaneAccount = paneAccount
  const laterPane = { ...pane, paneKey: 'tab-2:leaf-2', pty: makePty('pty-2'), session: null }
  const snapshotReads = vi.fn(() => ({
    accounts: [],
    activeAccountId: hostAccount,
    systemDefaultDir: '/tmp/sys',
    accountDirs: { 'acc-a': '/tmp/a', 'acc-b': '/tmp/b' }
  }))
  let cooldowns = options?.cooldowns
  const realClaude = createClaudeAutomaticTerminalAdapter(
    makeMockRuntime(pty, {
      accounts: {
        getClaudeAccountsSnapshot: () => snapshotReads()
      },
      store: () => ({
        getSettings: () => ({
          activeClaudeManagedAccountId: hostAccount,
          accountCooldowns: { claude: cooldowns }
        }),
        updateSettings: (patch) => {
          cooldowns = patch.accountCooldowns?.claude
        }
      }),
      listClaudePanes: () => [{ pty, session: pane.session }],
      claudePaneOf: () => ({ pty, session: pane.session }),
      getAgentStatusRowsForPane: () => (row ? [row] : [])
    })
  )

  const restarted: { ptyId: string; followupPrompt?: string }[] = []
  const paneMover = new AutomaticPaneMover({
    isSwitchingEnabled: () => options?.switchingEnabled ?? true,
    continuesAfterUsageLimit: () => options?.continuesAfterLimit ?? true,
    phaseOf: () => 'done',
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: async (ptyId, s) => {
      if (ptyId === laterPane.pty.ptyId && options?.laterPaneRestart) {
        await options.laterPaneRestart
        return { ok: false, reason: 'busy' }
      }
      restarted.push({ ptyId, followupPrompt: s.followupPrompt })
      const nextPtyId = `${ptyId}-next`
      currentPane = { ...currentPane, pty: makePty(nextPtyId) }
      const followup = s.followupPrompt ? Promise.withResolvers<boolean>() : undefined
      if (followup && s.followupPrompt) {
        const startupFollowup = {
          agent: s.agent,
          prompt: s.followupPrompt,
          onSettled: followup.resolve
        }
        Reflect.apply(
          AgentTerminalLaunches.prototype.deliverFollowup,
          {
            host: {
              deliverStartupFollowup: async (handle: string) => {
                await s.followupBeforePaste?.(handle)
                return options?.followup?.deliver(handle) ?? true
              }
            }
          },
          [{ handle: nextPtyId }, { startupFollowup }, options?.followup?.adopted ?? false]
        )
      }
      return { ok: true, ptyId: nextPtyId, followupAccepted: followup?.promise }
    }
  })
  const paneAccountSpy = vi.fn((candidate: AutomaticSwitchTerminalPane) =>
    candidate.pty.ptyId === currentPane.pty.ptyId ? currentPaneAccount : paneAccount
  )
  const hostAccountSpy = vi.fn(() => hostAccount)
  const terminalAdapter = {
    ...realClaude,
    panes: async () => (options?.laterPaneRestart ? [currentPane, laterPane] : [currentPane]),
    paneForKey: (key: string) => (key === PANE_KEY ? currentPane : null),
    paneAccount: paneAccountSpy,
    hostAccount: hostAccountSpy,
    paneStillMoves: () => true,
    noteRestarted: (_ptyId: string, nextAccount: string | null | undefined) => {
      currentPaneAccount = nextAccount
    }
  }
  const switchSpy = vi.fn(async (req: { cuts: readonly AutomaticAccountSwitchCut[] }) => {
    if (options?.switchImpl) {
      return options.switchImpl(req.cuts)
    }
    hostAccount = 'acc-b'
    return { ...req.cuts[0], movedTo: 'Account B' }
  })
  const adapters = new Map<AutomaticSwitchProvider, AutomaticSwitchAdapter>([
    [
      'claude',
      {
        provider: 'claude',
        label: 'Claude',
        after: () => options?.after ?? 0,
        idle: () => true,
        stateKey: () => 'k',
        terminal: terminalAdapter,
        switch: switchSpy
      }
    ]
  ])
  const trigger = new TerminalUsageLimit({
    isSwitchingEnabled: () => options?.switchingEnabled ?? true,
    adapters: () => adapters,
    paneMover: () => paneMover,
    hostLaunchHome: async () => ({ variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/a' }),
    readHookRow: () =>
      currentPane.pty.ptyId === PTY_ID ? (row ?? null) : (options?.replacementRow?.() ?? null),
    phaseOf: () => 'done',
    readCooldowns: () => cooldowns,
    now: () => NOW
  })
  return {
    trigger,
    paneMover,
    cooldowns: () => cooldowns,
    currentPtyId: () => currentPane.pty.ptyId,
    switchSpy,
    restarted,
    snapshotReads,
    paneAccountSpy,
    hostAccountSpy,
    setHostAccount: (next: string | null) => {
      hostAccount = next
    }
  }
}

describe('TerminalUsageLimit', () => {
  it.each(['refused', 'timeout', 'adopted', 'accepted', 'off', 'queued', 'hook', 'title'])(
    'reports the original worker stop when continuation fails before a new turn (%s)',
    async (delivery) => {
      vi.useFakeTimers()
      const db = new OrchestrationDb(':memory:')
      try {
        const row = makeRow()
        const continuations: string[] = []
        const laterPane = delivery === 'queued' ? Promise.withResolvers<void>() : null
        const titleTurn = delivery === 'title'
        const heldRefusal =
          titleTurn || delivery === 'hook' ? Promise.withResolvers<boolean>() : null
        const accepts = delivery === 'accepted' || laterPane !== null
        let replacementRow: AgentStatusIpcPayload | null = null
        const h = makeClaudeHarness({
          row,
          continuesAfterLimit: delivery !== 'off',
          laterPaneRestart: laterPane?.promise,
          replacementRow: () => replacementRow,
          followup: {
            adopted: delivery === 'adopted',
            deliver: (handle) => {
              if (accepts) {
                replacementRow = makeRow({
                  state: 'working',
                  stateStartedAt: NOW,
                  turnStartedAt: NOW
                })
                continuations.push(handle)
              }
              return delivery === 'timeout'
                ? new Promise<boolean>(() => {})
                : (heldRefusal?.promise ?? Promise.resolve(accepts))
            }
          }
        })
        const run = db.runs.createRun({
          objective: 'collect a report',
          coordinatorHandle: 'coordinator',
          coordinatorPaneKey: 'coordinator-tab:coordinator-leaf'
        })
        const task = db.tasks.createTask({ spec: 'inspect a file', runId: run.id })
        const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
          creator: { kind: 'system' },
          maxDepth: 10,
          taskId: task.id,
          startOptions: { topology: 'current', agent: 'claude' }
        })
        db.workerAuthority.prepareStartingWorkerAuthority({
          dispatchId: dispatch.id,
          handle: PTY_ID,
          paneKey: PANE_KEY,
          processIncarnation: `incarnation:${PTY_ID}`,
          worktreeId: 'wt-1',
          terminalOwnership: 'created',
          effects: [],
          setupState: 'not_applicable'
        })
        db.workerDispatches.markWorkerDispatchReady(dispatch.id)
        const stops = new TerminalWorkerTurnStops({
          getDb: () => db,
          getHandle: h.currentPtyId,
          getProcessIncarnation: (handle) => `incarnation:${handle}`,
          readHookRow: () => (h.currentPtyId() === PTY_ID ? row : replacementRow),
          awaitLimitSwitch: (key, startedAt) => h.trigger.awaitLimitSwitch(key, startedAt),
          classifyLimit: (status, now) => h.trigger.classifyLimit(status, now),
          readScreen: vi.fn().mockRejectedValue(new Error('No original stop screen')),
          setTimer: startUnrefTimeout,
          takeOpenApproval: async () => null,
          markApprovalReported: () => {},
          isWaitingForMail: () => false,
          notify: () => {}
        })
        const change = movedToDone()
        h.trigger.observe(change)
        stops.observe(change)
        const outcome = h.trigger.awaitLimitSwitch(PANE_KEY, row.stateStartedAt)
        const reports = () => db.runDeliveries.getUnreadRunMailbox(run.id, 20, ['escalation'])
        if (delivery === 'timeout') {
          await vi.advanceTimersByTimeAsync(89_999)
          expect(h.currentPtyId()).toBe('pty-1-next')
          expect(reports()).toHaveLength(0)
          await vi.advanceTimersByTimeAsync(1)
        }
        if (laterPane) {
          await vi.advanceTimersByTimeAsync(90_001)
          laterPane.resolve()
        }
        if (heldRefusal) {
          await vi.advanceTimersByTimeAsync(0)
          if (titleTurn) {
            const working: AgentPaneChange = {
              ...change,
              kind: 'seeded',
              phase: 'working',
              fromTitle: true
            }
            h.trigger.observe(working)
            stops.observe(working)
          } else {
            replacementRow = makeRow({ state: 'working', stateStartedAt: NOW, turnStartedAt: NOW })
          }
          heldRefusal.resolve(false)
        }
        expect(await outcome).toEqual(
          titleTurn ? { outcome: 'superseded' } : { outcome: 'moved', continued: accepts }
        )
        await vi.advanceTimersByTimeAsync(0)
        expect(continuations).toEqual(accepts ? ['pty-1-next'] : [])
        const reportExpected = !accepts && !heldRefusal
        const failures = reports().map(({ payload }) => JSON.parse(payload ?? '{}').failureKind)
        expect(failures).toEqual(reportExpected ? ['usageLimitReached'] : [])
        if (reportExpected) {
          expect(readWorkerPresence(db, dispatch.id)?.fence).toBe(
            `incarnation:${PTY_ID}:${row.stateStartedAt}`
          )
        }
      } finally {
        db.close()
        vi.useRealTimers()
      }
    }
  )

  it('keeps a restored pane in place when its refusal predates a manual switch', async () => {
    const manualFloor = makeClaudeHarness({
      hostAccount: 'acc-b',
      paneAccount: 'acc-a',
      after: NOW,
      cooldowns: { 'acc-a': NOW + 3600_000 }
    })
    manualFloor.trigger.observe({
      kind: 'seeded',
      paneKey: PANE_KEY,
      workspace: { worktreeId: 'wt-1', sshHostId: null },
      phase: 'done',
      at: NOW
    })
    expect(await manualFloor.trigger.awaitLimitSwitch(PANE_KEY, NOW - 1000)).toEqual({
      outcome: 'unmoved'
    })
    expect(manualFloor.switchSpy).not.toHaveBeenCalled()
    expect(manualFloor.restarted).toEqual([])
  })
})
