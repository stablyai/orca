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
import { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'
import {
  createAntigravityAutomaticTerminalAdapter,
  createClaudeAutomaticTerminalAdapter,
  type AutomaticTerminalRuntime
} from '../../session-lifecycle/projection/automatic-terminal-adapters'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { formatPaneCannotFollowNotice, TerminalUsageLimit } from './terminal-usage-limit'

const NOW = Date.UTC(2026, 11, 8, 18, 0, 0)
const PANE_KEY = 'tab-1:leaf-1'
const PTY_ID = 'pty-1'

const makePty = (ptyId = PTY_ID): RuntimePtyWorktreeRecord =>
  ({
    ptyId,
    worktreeId: 'wt-1',
    cwd: '/tmp/wt-1',
    connectionId: null,
    connected: true
  }) as unknown as RuntimePtyWorktreeRecord

const makeRow = (overrides: Partial<AgentStatusIpcPayload> = {}) =>
  ({
    agentType: 'claude',
    state: 'done',
    paneKey: PANE_KEY,
    connectionId: null,
    receivedAt: NOW,
    stateStartedAt: NOW - 1000,
    mainAgent: {
      state: 'done',
      stateStartedAt: NOW - 1000,
      failure: { error: 'rate_limit', message: "You've hit your limit · resets 8pm (UTC)" }
    },
    ...overrides
  }) as AgentStatusIpcPayload

const movedToDone = (
  overrides: Partial<Extract<AgentPaneChange, { kind: 'moved' }>> = {}
): AgentPaneChange => ({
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
    resolveHostLaunchHome: async () => ({ variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/a' }),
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
  cannotFollowReason?: 'agent-team'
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
    ...(options?.cannotFollow ? { cannotFollow: true } : {}),
    ...(options?.cannotFollowReason ? { cannotFollowReason: options.cannotFollowReason } : {})
  }
  const snapshotReads = vi.fn(() => ({
    activeAccountId: hostAccount,
    systemDefaultDir: '/tmp/sys',
    accountDirs: { 'acc-a': '/tmp/a', 'acc-b': '/tmp/b' }
  }))
  const realClaude = createClaudeAutomaticTerminalAdapter(
    makeMockRuntime(pty, {
      accounts: {
        getClaudeAccountsSnapshot:
          snapshotReads as unknown as AutomaticTerminalRuntime['accounts']['getClaudeAccountsSnapshot']
      },
      store: () => ({ getSettings: () => ({ activeClaudeAccountId: hostAccount }) }),
      listClaudePanes: () => [{ pty, session: pane.session }],
      claudePaneOf: () => ({ pty, session: pane.session }),
      getAgentStatusRowsForPane: () => (row ? [row] : [])
    })
  )

  const notices: { ptyId: string; text: string | null }[] = []
  const restarted: { ptyId: string; followupPrompt?: string }[] = []
  const paneMover = new AutomaticPaneMover({
    isSwitchingEnabled: () => options?.switchingEnabled ?? true,
    continuesAfterUsageLimit: () => options?.continuesAfterLimit ?? true,
    phaseOf: () => 'done',
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: async (ptyId, s) => {
      restarted.push({ ptyId, followupPrompt: s.followupPrompt })
      return { ok: true, ptyId: `${ptyId}-next` }
    },
    onPaneCannotFollow: (p, ctx) =>
      notices.push({ ptyId: p.pty.ptyId, text: formatPaneCannotFollowNotice(p, ctx) })
  })
  const paneAccountSpy = vi.fn(() => paneAccount)
  const hostAccountSpy = vi.fn(() => hostAccount)
  const terminalAdapter = {
    ...realClaude,
    panes: async () => [pane],
    paneForKey: (key: string) => (key === PANE_KEY ? pane : null),
    paneAccount: paneAccountSpy,
    hostAccount: hostAccountSpy,
    paneStillMoves: () => true
  }
  const switchSpy = vi.fn(async (req: { cuts: readonly AutomaticAccountSwitchCut[] }) => {
    if (options?.switchImpl) {
      return options.switchImpl(req.cuts)
    }
    const from = hostAccount
    hostAccount = 'acc-b'
    void paneMover.moveAfterSwitch('claude', terminalAdapter, from, {
      limitedPaneKeys: new Set(
        req.cuts.flatMap((c) => (c.subject?.kind === 'terminal' ? [c.subject.paneKey] : []))
      ),
      movedToLabel: 'Account B'
    })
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
    readHookRow: () => row ?? null,
    phaseOf: () => 'done',
    readCooldowns: () => options?.cooldowns,
    emitPaneNotice: (ptyId, text) => notices.push({ ptyId, text }),
    now: () => NOW
  })
  return {
    trigger,
    switchSpy,
    restarted,
    notices,
    snapshotReads,
    paneAccountSpy,
    hostAccountSpy,
    setHostAccount: (next: string | null) => {
      hostAccount = next
    }
  }
}

describe('TerminalUsageLimit', () => {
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
    expect(h.notices).toEqual([])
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

  it('switches, resumes with continue prompt (or none when off), and resolves moved silently', async () => {
    const h = makeClaudeHarness({ continuesAfterLimit: true })
    h.trigger.observe(movedToDone())
    expect(await h.trigger.awaitLimitSwitch(PANE_KEY, NOW - 1000)).toEqual({ outcome: 'moved' })
    expect(h.switchSpy).toHaveBeenCalledTimes(1)
    expect(h.restarted).toEqual([
      { ptyId: PTY_ID, followupPrompt: NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE }
    ])
    expect(h.notices).toEqual([])

    const off = makeClaudeHarness({ continuesAfterLimit: false })
    off.trigger.observe(movedToDone())
    expect(await off.trigger.awaitLimitSwitch(PANE_KEY, NOW - 1000)).toEqual({ outcome: 'moved' })
    expect(off.restarted).toEqual([{ ptyId: PTY_ID, followupPrompt: undefined }])
  })

  it('emits one in-pane note on skip reason and switches without restarting Agent Teams', async () => {
    const h = makeClaudeHarness({
      switchImpl: async (cuts) => ({ reasons: [{ cut: cuts[0], reason: 'no-other-account' }] })
    })
    h.trigger.observe(movedToDone())
    const outcome = await h.trigger.awaitLimitSwitch(PANE_KEY, NOW - 1000)
    expect(outcome?.outcome).toBe('unmoved')
    expect(outcome && 'reasonText' in outcome ? outcome.reasonText : '').toContain(
      'one Claude account'
    )
    expect(h.notices).toHaveLength(1)

    const team = makeClaudeHarness({ cannotFollow: true, cannotFollowReason: 'agent-team' })
    team.trigger.observe(movedToDone())
    expect(await team.trigger.awaitLimitSwitch(PANE_KEY, NOW - 1000)).toEqual({
      outcome: 'unmoved'
    })
    expect(team.switchSpy).toHaveBeenCalledTimes(1)
    expect(team.restarted).toEqual([])
    expect(team.notices[0]?.text).toContain('Restart the team')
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
      outcome: 'moved'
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
    const notices: string[] = []
    const paneMover = new AutomaticPaneMover({
      isSwitchingEnabled: () => true,
      continuesAfterUsageLimit: () => true,
      phaseOf: () => 'done',
      restartRefusalBeforeStop: () => null,
      restartAgentPaneInPlace: async (ptyId, session) => {
        restarted.push({ ptyId, followupPrompt: session.followupPrompt })
        return { ok: true, ptyId: `${ptyId}-next` }
      },
      onPaneCannotFollow: (p, ctx) => notices.push(formatPaneCannotFollowNotice(p, ctx))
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
      readHookRow: () => agyRow,
      phaseOf: () => 'done',
      readCooldowns: () => ({ 'user-a@example.com:gemini': NOW + 3600_000 }),
      emitPaneNotice: () => {},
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
        cannotFollow: true,
        cannotFollowReason: 'agent-team'
      }
    )
    expect(moved).toBe(false)
    expect(panesSpy).not.toHaveBeenCalled()
    expect(notices).toHaveLength(1)
  })

  it('single-flights concurrent limits on two panes and gives both the continue prompt', async () => {
    let host: string | null = 'acc-a'
    const panes: AutomaticSwitchTerminalPane[] = [1, 2].map((n) => ({
      agent: 'claude',
      pty: makePty(`pty-${n}`),
      paneKey: `t:${n}`,
      session: { key: 'session_id', id: `s${n}` }
    }))
    const restarted: { ptyId: string; followupPrompt?: string }[] = []
    const paneMover = new AutomaticPaneMover({
      isSwitchingEnabled: () => true,
      continuesAfterUsageLimit: () => true,
      phaseOf: () => 'done',
      restartRefusalBeforeStop: () => null,
      restartAgentPaneInPlace: async (ptyId, s) => {
        restarted.push({ ptyId, followupPrompt: s.followupPrompt })
        return { ok: true, ptyId: `${ptyId}-next` }
      }
    })
    const terminal: NonNullable<AutomaticSwitchAdapter['terminal']> = {
      agents: ['claude'],
      resumes: true,
      limit: () => ({ resetsAt: NOW + 3600_000 }),
      panes: async () => panes,
      paneForKey: (k) => panes.find((p) => p.paneKey === k) ?? null,
      paneAccount: () => 'acc-a',
      hostAccount: () => host,
      hostLaunchHome: async () => ({ variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/a' }),
      isAccountSpent: () => true,
      paneStillMoves: () => true
    }
    const switchSpy = vi.fn(async (req: { cuts: readonly AutomaticAccountSwitchCut[] }) => {
      await Promise.resolve()
      host = 'acc-b'
      void paneMover.moveAfterSwitch('claude', terminal, 'acc-a', {
        limitedPaneKeys: new Set(req.cuts.flatMap((c) => (c.subject ? [c.subject.paneKey] : [])))
      })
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
      readHookRow: (k) => makeRow({ paneKey: k }),
      phaseOf: () => 'done',
      readCooldowns: () => undefined,
      emitPaneNotice: () => {},
      now: () => NOW
    })
    trigger.observe(movedToDone({ paneKey: 't:1' }))
    trigger.observe(movedToDone({ paneKey: 't:2' }))
    expect(
      await Promise.all([
        trigger.awaitLimitSwitch('t:1', NOW - 1000),
        trigger.awaitLimitSwitch('t:2', NOW - 1000)
      ])
    ).toEqual([{ outcome: 'moved' }, { outcome: 'moved' }])
    expect(switchSpy).toHaveBeenCalledTimes(1)
    expect(restarted).toEqual([
      { ptyId: 'pty-1', followupPrompt: NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE },
      { ptyId: 'pty-2', followupPrompt: NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE }
    ])
  })
})
