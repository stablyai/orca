import { describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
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
import { unrefTimer } from '../../construction/orca-runtime-terminal-worker-restart-resume'
import { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'
import {
  createAntigravityAutomaticTerminalAdapter,
  createClaudeAutomaticTerminalAdapter,
  type AutomaticTerminalRuntime
} from '../../session-lifecycle/projection/automatic-terminal-adapters'
import { createCodexAutomaticTerminalAdapter } from '../../session-lifecycle/projection/codex-automatic-terminal-adapter'
import { OrcaRuntimeWithTerminalCreateDeduplication } from '../launch/terminal-create-deduplication'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { TerminalUsageLimit } from './terminal-usage-limit'

const NOW = Date.UTC(2026, 11, 8, 18, 0, 0)
const PANE_KEY = 'tab-1:leaf-1'
const PTY_ID = 'pty-1'

const makePty = (ptyId = PTY_ID): RuntimePtyWorktreeRecord =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal PTY record fixture for unit tests
  ({
    ptyId,
    worktreeId: 'wt-1',
    cwd: '/tmp/wt-1',
    connectionId: null,
    connected: true
  }) as unknown as RuntimePtyWorktreeRecord

const makeRow = (overrides: Partial<AgentStatusIpcPayload> = {}) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal hook status payload fixture for unit tests
  ({
    agentType: 'claude',
    state: 'done',
    paneKey: PANE_KEY,
    connectionId: null,
    receivedAt: NOW,
    stateStartedAt: NOW - 1000,
    mainAgent: {
      state: 'done',
      outcome: 'failure',
      stateStartedAt: NOW - 1000,
      failure: { error: 'rate_limit', message: "You've hit your limit · resets 8pm (UTC)" }
    },
    ...overrides
  }) as AgentStatusIpcPayload

const movedToDone = (
  overrides: Partial<Extract<AgentPaneChange, { kind: 'moved' }>> = {}
): Extract<AgentPaneChange, { kind: 'moved' }> => ({
  kind: 'moved',
  paneKey: PANE_KEY,
  workspace: { worktreeId: 'wt-1', sshHostId: null },
  from: 'working',
  to: 'done',
  at: NOW,
  transition: 'errored',
  ...overrides
})

const flush = async () => {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve()
  }
}

const makeMockRuntime = (
  pty: RuntimePtyWorktreeRecord,
  overrides: Partial<AutomaticTerminalRuntime> = {}
): AutomaticTerminalRuntime =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal AutomaticTerminalRuntime test double
  ({
    ptysById: new Map([[pty.ptyId, pty]]),
    ptyController: () => null,
    restartedClaudePanes: new Map(),
    getClaudeSelectionEpoch: () => 1,
    agyTerminalNotes: new Map(),
    agyPanePlans: async () => {},
    handleByPtyId: new Map(),
    claudeAgentTeams: { holdsHandle: () => false },
    accounts: {
      getClaudeAccountsSnapshot: () => ({
        activeAccountId: null,
        systemDefaultDir: '/tmp/sys',
        accountDirs: {}
      })
    },
    store: () => undefined,
    isReattachedPty: () => false,
    getPtyRecordForPaneKey: () => pty,
    paneOfPty: () => ({ paneKey: PANE_KEY }),
    listClaudePanes: () => [],
    snapshotAgyHostPtys: () => [],
    claudePaneOf: () => null,
    getAgentStatusRowsForPane: () => [],
    agyTerminalOf: () => null,
    agyInFront: async () => true,
    forgetAgyInvocation: () => {},
    ...overrides
  }) as unknown as AutomaticTerminalRuntime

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
  const realClaude = createClaudeAutomaticTerminalAdapter(
    makeMockRuntime(pty, {
      accounts: {
        getClaudeAccountsSnapshot: () => snapshotReads()
      },
      store: () => ({ getSettings: () => ({ activeClaudeManagedAccountId: hostAccount }) }),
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
          OrcaRuntimeWithTerminalCreateDeduplication.prototype['deliverTerminalStartupFollowup'],
          { deliverStartupFollowup: options?.followup?.deliver ?? (async () => true) },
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
    const from = hostAccount
    hostAccount = 'acc-b'
    void paneMover.moveAfterSwitch('claude', terminalAdapter, from)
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
    readHookRow: () => (currentPane.pty.ptyId === PTY_ID ? (row ?? null) : null),
    phaseOf: () => 'done',
    readCooldowns: () => options?.cooldowns,
    now: () => NOW
  })
  return {
    trigger,
    paneMover,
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
          followup: {
            adopted: delivery === 'adopted',
            deliver: (handle) => {
              if (accepts) {
                continuations.push(handle)
              }
              return delivery === 'timeout'
                ? new Promise<boolean>(() => {})
                : (heldRefusal?.promise ?? Promise.resolve(accepts))
            }
          }
        })
        const run = db.createRun({
          objective: 'collect a report',
          coordinatorHandle: 'coordinator',
          coordinatorPaneKey: 'coordinator-tab:coordinator-leaf'
        })
        const task = db.createTask({ spec: 'inspect a file', runId: run.id })
        const { dispatch } = db.createStartingWorkerDispatch({
          creator: { kind: 'system' },
          maxDepth: 10,
          taskId: task.id,
          startOptions: { topology: 'current', agent: 'claude' }
        })
        db.prepareStartingWorkerAuthority({
          dispatchId: dispatch.id,
          handle: PTY_ID,
          paneKey: PANE_KEY,
          processIncarnation: `incarnation:${PTY_ID}`,
          worktreeId: 'wt-1',
          terminalOwnership: 'created',
          effects: [],
          setupState: 'not_applicable'
        })
        db.markWorkerDispatchReady(dispatch.id)
        const stops = new TerminalWorkerTurnStops({
          getDb: () => db,
          getHandle: h.currentPtyId,
          getProcessIncarnation: (handle) => `incarnation:${handle}`,
          readHookRow: () => (h.currentPtyId() === PTY_ID ? row : replacementRow),
          awaitLimitSwitch: (key, startedAt) => h.trigger.awaitLimitSwitch(key, startedAt),
          classifyLimit: (status, now) => h.trigger.classifyLimit(status, now),
          readScreen: vi.fn().mockRejectedValue(new Error('No original stop screen')),
          setTimer: unrefTimer,
          takeOpenApproval: async () => null,
          markApprovalReported: () => {},
          isWaitingForMail: () => false,
          notify: () => {}
        })
        const change = movedToDone()
        h.trigger.observe(change)
        stops.observe(change)
        const outcome = h.trigger.awaitLimitSwitch(PANE_KEY, row.stateStartedAt)
        const reports = () => db.getUnreadRunMailbox(run.id, 20, ['escalation'])
        if (delivery === 'timeout') {
          await vi.advanceTimersByTimeAsync(89_999)
          expect(h.currentPtyId()).toBe('pty-1-next')
          expect(reports()).toHaveLength(0)
          await vi.advanceTimersByTimeAsync(1)
        }
        if (laterPane) {
          await vi.advanceTimersByTimeAsync(90_001)
          expect(await h.paneMover.followupAccepted('pty-1-next')).toBe(false)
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

  it.each([
    [
      'pooled Claude reply',
      {
        row: makeRow({
          mainAgent: {
            state: 'done',
            stateStartedAt: NOW - 1000,
            failure: {
              error: 'rate_limit',
              message:
                'All available accounts have exhausted a shared session or weekly usage limit; earliest reset at 2026-12-08T20:00:00Z'
            }
          }
        })
      }
    ],
    [
      'non-limit turn end with nothing cooling',
      { row: makeRow({ mainAgent: { state: 'done', stateStartedAt: NOW - 1000 } }) }
    ],
    ['turn ended at or before switch floor', { after: NOW - 1000 }],
    [
      'reset already passed',
      {
        row: makeRow({
          mainAgent: {
            state: 'done',
            stateStartedAt: NOW - 2 * 3600_000,
            failure: { error: 'rate_limit', message: "You've hit your limit · resets 5pm (UTC)" }
          }
        })
      }
    ],
    ['unknown launch-seeded account', { paneAccount: undefined }],
    ['different account not cooling', { paneAccount: 'acc-b', hostAccount: 'acc-a' }],
    ['switching disabled', { switchingEnabled: false }]
  ])('does nothing for %s', async (_label, opts) => {
    const h = makeClaudeHarness(opts)
    h.trigger.observe(movedToDone())
    await flush()
    expect(h.switchSpy).not.toHaveBeenCalled()
    expect(h.restarted).toEqual([])
  })

  it('reads zero account snapshots on non-limit ends while idle, and ignores SSH panes', async () => {
    const h = makeClaudeHarness({
      row: makeRow({ mainAgent: { state: 'done', stateStartedAt: NOW - 1000 } })
    })
    h.trigger.observe(movedToDone())
    await flush()
    expect(h.snapshotReads).not.toHaveBeenCalled()
    expect(h.paneAccountSpy).not.toHaveBeenCalled()
    expect(h.hostAccountSpy).not.toHaveBeenCalled()

    const ssh = makeClaudeHarness()
    ssh.trigger.observe(movedToDone({ workspace: { worktreeId: 'wt-1', sshHostId: 'ssh:box' } }))
    await flush()
    expect(ssh.switchSpy).not.toHaveBeenCalled()
  })

  it('returns unmoved reason on skip and switches without restarting Agent Teams', async () => {
    const h = makeClaudeHarness({
      switchImpl: async (cuts) => ({ reasons: [{ cut: cuts[0], reason: 'no-other-account' }] })
    })
    h.trigger.observe(movedToDone())
    const outcome = await h.trigger.awaitLimitSwitch(PANE_KEY, NOW - 1000)
    expect(outcome?.outcome).toBe('unmoved')
    expect(outcome && 'reasonText' in outcome ? outcome.reasonText : '').toContain(
      'one Claude account'
    )

    const team = makeClaudeHarness({ cannotFollow: true })
    team.trigger.observe(movedToDone())
    expect(await team.trigger.awaitLimitSwitch(PANE_KEY, NOW - 1000)).toEqual({
      outcome: 'unmoved'
    })
    expect(team.switchSpy).toHaveBeenCalledTimes(1)
    expect(team.restarted).toEqual([])
  })

  it('moves spent-account panes at turn end (normal finish or concurrent switch) with no second switch', async () => {
    const normal = makeClaudeHarness({
      row: makeRow({ mainAgent: { state: 'done', stateStartedAt: NOW - 1000 } }),
      hostAccount: 'acc-b',
      paneAccount: 'acc-a',
      cooldowns: { 'acc-a': NOW + 3600_000 }
    })
    normal.trigger.observe(movedToDone({ transition: 'turn-finished' }))
    await flush()
    expect(normal.switchSpy).not.toHaveBeenCalled()
    expect(normal.restarted).toEqual([{ ptyId: PTY_ID, followupPrompt: undefined }])

    let setHost!: (next: string | null) => void
    const concurrent = makeClaudeHarness({
      hostAccount: 'acc-a',
      paneAccount: 'acc-a',
      cooldowns: { 'acc-a': NOW + 3600_000 },
      switchImpl: async () => {
        setHost('acc-b')
        return undefined
      }
    })
    setHost = concurrent.setHostAccount
    concurrent.trigger.observe(movedToDone())
    expect(await concurrent.trigger.awaitLimitSwitch(PANE_KEY, NOW - 1000)).toEqual({
      outcome: 'moved',
      continued: true
    })
    expect(concurrent.restarted).toEqual([
      { ptyId: PTY_ID, followupPrompt: NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE }
    ])
  })

  it('moves a busy Antigravity pane at turn end and skips fleet inventory for unmovable team panes', async () => {
    const pty = makePty('pty-agy')
    const agyRow = makeRow({
      agentType: 'antigravity',
      mainAgent: { state: 'done', stateStartedAt: NOW - 1000 }
    })
    const realAgy = createAntigravityAutomaticTerminalAdapter(
      makeMockRuntime(pty, {
        agyTerminalNotes: new Map([
          [pty.ptyId, { account: 'user-a@example.com', conversationId: 'conv-1', exit: () => {} }]
        ]),
        snapshotAgyHostPtys: () => [pty],
        getAgentStatusRowsForPane: () => [agyRow],
        agyTerminalOf: () => ({ pty, session: { key: 'session_id', id: 'conv-1' } })
      })
    )
    const restarted: { ptyId: string; followupPrompt?: string }[] = []
    const paneMover = new AutomaticPaneMover({
      isSwitchingEnabled: () => true,
      continuesAfterUsageLimit: () => true,
      phaseOf: () => 'done',
      restartRefusalBeforeStop: () => null,
      restartAgentPaneInPlace: async (ptyId, session) => {
        restarted.push({ ptyId, followupPrompt: session.followupPrompt })
        return { ok: true, ptyId: `${ptyId}-next` }
      }
    })
    const adapters = new Map<AutomaticSwitchProvider, AutomaticSwitchAdapter>([
      [
        'antigravity',
        {
          provider: 'antigravity',
          label: 'Antigravity',
          after: () => 0,
          idle: () => true,
          stateKey: () => 'k',
          terminal: {
            ...realAgy,
            hostAccount: () => 'user-b@example.com',
            paneStillMoves: () => true
          },
          switch: vi.fn(async () => undefined)
        }
      ]
    ])
    const trigger = new TerminalUsageLimit({
      isSwitchingEnabled: () => true,
      adapters: () => adapters,
      paneMover: () => paneMover,
      hostLaunchHome: async () => ({ variable: 'ANTIGRAVITY_HOME', path: '/tmp/agy-a' }),
      readHookRow: () => agyRow,
      phaseOf: () => 'done',
      readCooldowns: () => ({ 'user-a@example.com:gemini': NOW + 3600_000 }),
      now: () => NOW
    })
    trigger.observe(movedToDone({ transition: 'turn-finished' }))
    await flush()
    expect(restarted).toEqual([{ ptyId: 'pty-agy', followupPrompt: undefined }])

    const panesSpy = vi.fn(async () => [])
    const moved = await paneMover.movePane(
      'claude',
      {
        agents: ['claude'],
        resumes: true,
        panes: panesSpy,
        paneAccount: () => 'acc-a',
        hostAccount: () => 'acc-b'
      },
      {
        agent: 'claude',
        pty: makePty('pty-team'),
        paneKey: PANE_KEY,
        session: { key: 'session_id', id: 's-team' },
        cannotFollow: true
      }
    )
    expect(moved).toBe(false)
    expect(panesSpy).not.toHaveBeenCalled()
  })

  it('single-flights concurrent limits on two panes and gives both the continue prompt', async () => {
    let host: string | null = 'acc-a'
    const panes: AutomaticSwitchTerminalPane[] = [1, 2].map((n) => ({
      agent: 'claude',
      pty: makePty(`pty-${n}`),
      paneKey: `t:${n}`,
      session: { key: 'session_id', id: `s${n}` }
    }))
    const accountByPty = new Map<string, string | null | undefined>([
      ['pty-1', 'acc-a'],
      ['pty-2', 'acc-a']
    ])
    const restarted: { ptyId: string; followupPrompt?: string }[] = []
    const paneMover = new AutomaticPaneMover({
      isSwitchingEnabled: () => true,
      continuesAfterUsageLimit: () => true,
      phaseOf: () => 'done',
      restartRefusalBeforeStop: () => null,
      restartAgentPaneInPlace: async (ptyId, s) => {
        restarted.push({ ptyId, followupPrompt: s.followupPrompt })
        const nextPtyId = `${ptyId}-next`
        const idx = panes.findIndex((p) => p.pty.ptyId === ptyId)
        if (idx !== -1) {
          panes[idx] = { ...panes[idx]!, pty: makePty(nextPtyId) }
        }
        return { ok: true, ptyId: nextPtyId, followupAccepted: Promise.resolve(true) }
      }
    })
    const terminal: NonNullable<AutomaticSwitchAdapter['terminal']> = {
      agents: ['claude'],
      resumes: true,
      limit: () => ({ resetsAt: NOW + 3600_000 }),
      panes: async () => panes,
      paneForKey: (k) => panes.find((p) => p.paneKey === k) ?? null,
      paneAccount: (p) => accountByPty.get(p.pty.ptyId),
      hostAccount: () => host,
      paneStillMoves: () => true,
      noteRestarted: (ptyId, nextAccount) => {
        accountByPty.set(ptyId, nextAccount)
      }
    }
    const switchSpy = vi.fn(async (req: { cuts: readonly AutomaticAccountSwitchCut[] }) => {
      await Promise.resolve()
      host = 'acc-b'
      void paneMover.moveAfterSwitch('claude', terminal, 'acc-a')
      return { ...req.cuts[0], movedTo: 'Account B' }
    })
    const adapters = new Map<AutomaticSwitchProvider, AutomaticSwitchAdapter>([
      [
        'claude',
        {
          provider: 'claude',
          label: 'Claude',
          after: () => 0,
          idle: () => true,
          stateKey: () => 'k',
          terminal,
          switch: switchSpy
        }
      ]
    ])
    const trigger = new TerminalUsageLimit({
      isSwitchingEnabled: () => true,
      adapters: () => adapters,
      paneMover: () => paneMover,
      hostLaunchHome: async () => ({ variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/a' }),
      readHookRow: (k) => makeRow({ paneKey: k }),
      phaseOf: () => 'done',
      readCooldowns: () => undefined,
      now: () => NOW
    })
    trigger.observe(movedToDone({ paneKey: 't:1' }))
    trigger.observe(movedToDone({ paneKey: 't:2' }))
    const moved = { outcome: 'moved', continued: true }
    expect(
      await Promise.all([
        trigger.awaitLimitSwitch('t:1', NOW - 1000),
        trigger.awaitLimitSwitch('t:2', NOW - 1000)
      ])
    ).toEqual([moved, moved])
    expect(switchSpy).toHaveBeenCalledTimes(1)
    expect(restarted).toEqual([
      { ptyId: 'pty-1', followupPrompt: NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE },
      { ptyId: 'pty-2', followupPrompt: NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE }
    ])
  })

  it('switches and resumes a Codex terminal on usage_limit_exceeded, and skips non-limit / WSL / history-sharing-off', async () => {
    const pty = makePty('pty-codex')
    let hostAccount: string | null = 'codex-a'
    let paneAccountRecord: { selectionKey: string; accountId: string | null } | null = {
      selectionKey: 'host',
      accountId: 'codex-a'
    }
    let shareHistory = true
    let accountsWarm = false
    const codexRow = (failure?: { error: string; message?: string; resetsAt?: number }) =>
      makeRow({
        agentType: 'codex',
        providerSession: {
          key: 'session_id',
          id: '019b-codex-thread',
          transcriptPath: '/tmp/codex-a/sessions/rollout-019b-codex-thread.jsonl'
        },
        mainAgent: {
          state: 'done',
          outcome: 'failure',
          stateStartedAt: NOW - 1000,
          ...(failure ? { failure } : {})
        }
      })

    let currentRow = codexRow({
      error: 'usage_limit_exceeded',
      message: "You've hit your usage limit.",
      resetsAt: NOW + 3600_000
    })
    const realCodex = createCodexAutomaticTerminalAdapter({
      ...makeMockRuntime(pty, {
        getAgentStatusRowsForPane: () => [currentRow],
        snapshotAgyHostPtys: () => [pty]
      }),
      store: () => ({
        getSettings: () => ({
          activeCodexManagedAccountId: hostAccount,
          codexShareHistoryAcrossAccounts: shareHistory
        })
      }),
      isCodexPaneAccountsWarm: () => accountsWarm,
      warmCodexPaneAccounts: async () => {
        accountsWarm = true
      },
      codexPaneAccount: (id) =>
        id === pty.ptyId ? paneAccountRecord : { selectionKey: 'host', accountId: hostAccount }
    })

    expect(realCodex.paneForKey).toBeUndefined()
    expect(await realCodex.panes()).toHaveLength(1)
    expect(realCodex.paneForKey).toBeDefined()
    expect(realCodex.limit?.(codexRow(), NOW)).toBeNull()
    expect(realCodex.limit?.(codexRow({ error: 'cyber_policy' }), NOW)).toBeNull()
    expect(realCodex.limit?.(currentRow, NOW)).toEqual({ resetsAt: NOW + 3600_000 })

    paneAccountRecord = { selectionKey: 'wsl:Ubuntu', accountId: 'codex-a' }
    expect(realCodex.paneAccount(realCodex.paneForKey!(PANE_KEY)!)).toBeUndefined()
    paneAccountRecord = { selectionKey: 'host', accountId: 'codex-a' }
    shareHistory = false
    expect(realCodex.resumes).toBe(false)
    shareHistory = true
    expect(realCodex.resumes).toBe(true)

    const restarted: { ptyId: string; followupPrompt?: string; useSelectedAccount?: true }[] = []
    let currentPty = pty
    const paneMover = new AutomaticPaneMover({
      isSwitchingEnabled: () => true,
      continuesAfterUsageLimit: () => true,
      phaseOf: () => 'done',
      restartRefusalBeforeStop: () => null,
      restartAgentPaneInPlace: async (ptyId, s) => {
        restarted.push({
          ptyId,
          followupPrompt: s.followupPrompt,
          useSelectedAccount: s.useSelectedAccount
        })
        currentPty = makePty(`${ptyId}-next`)
        return { ok: true, ptyId: currentPty.ptyId, followupAccepted: Promise.resolve(true) }
      }
    })
    const terminal = {
      ...realCodex,
      paneForKey: (k: string) => {
        const p = realCodex.paneForKey!(k)
        return p ? { ...p, pty: currentPty } : null
      },
      panes: async () => {
        const p = realCodex.paneForKey!(PANE_KEY)
        return p ? [{ ...p, pty: currentPty }] : []
      },
      paneStillMoves: () => true
    }
    const switchSpy = vi.fn(async (req: { cuts: readonly AutomaticAccountSwitchCut[] }) => {
      hostAccount = 'codex-b'
      void paneMover.moveAfterSwitch('codex', terminal, 'codex-a')
      return { ...req.cuts[0], movedTo: 'Codex B' }
    })
    const adapters = new Map<AutomaticSwitchProvider, AutomaticSwitchAdapter>([
      [
        'codex',
        {
          provider: 'codex',
          label: 'Codex',
          after: () => 0,
          idle: () => true,
          stateKey: () => 'k',
          terminal,
          switch: switchSpy
        }
      ]
    ])
    const trigger = new TerminalUsageLimit({
      isSwitchingEnabled: () => true,
      adapters: () => adapters,
      paneMover: () => paneMover,
      hostLaunchHome: async () => ({ variable: 'CODEX_HOME', path: '/tmp/codex-a' }),
      readHookRow: () => currentRow,
      phaseOf: () => 'done',
      readCooldowns: () => undefined,
      now: () => NOW
    })

    trigger.observe(movedToDone())
    expect(await trigger.awaitLimitSwitch(PANE_KEY, NOW - 1000)).toEqual({
      outcome: 'moved',
      continued: true
    })
    expect(switchSpy).toHaveBeenCalledTimes(1)
    expect(restarted).toEqual([
      {
        ptyId: 'pty-codex',
        followupPrompt: NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE,
        useSelectedAccount: true
      }
    ])

    // Disabling history sharing before stop cancels an admitted move, and keptOldAccount reports unmoved.
    const moveResults: boolean[] = []
    let keptFallback = false
    const mover2 = new AutomaticPaneMover({
      isSwitchingEnabled: () => true,
      continuesAfterUsageLimit: () => true,
      phaseOf: () => 'done',
      restartRefusalBeforeStop: () => null,
      restartAgentPaneInPlace: async (ptyId, _s, stillCurrent, beforeStop) => {
        if (!(await stillCurrent()) || !beforeStop(makePty(ptyId))) {
          return { ok: false, reason: 'busy' }
        }
        return keptFallback
          ? { ok: true, ptyId: `${ptyId}-fallback`, keptOldAccount: true }
          : { ok: true, ptyId: `${ptyId}-ok` }
      }
    })
    hostAccount = 'codex-b'
    currentPty = pty
    paneAccountRecord = { selectionKey: 'host', accountId: 'codex-a' }
    const paneForMove = { ...realCodex.paneForKey!(PANE_KEY)!, pty }
    // Disable sharing during stillCurrent -> refused before stop.
    const terminalToggle = {
      ...terminal,
      get resumes() {
        return shareHistory
      },
      paneStillMoves: async () => {
        shareHistory = false
        return true
      }
    }
    moveResults.push(await mover2.movePane('codex', terminalToggle, paneForMove))
    shareHistory = true
    keptFallback = true
    moveResults.push(await mover2.movePane('codex', terminal, paneForMove))
    expect(moveResults).toEqual([false, false])
  })
})
