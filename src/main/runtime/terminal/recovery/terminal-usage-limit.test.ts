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
  const realClaude = createClaudeAutomaticTerminalAdapter({
    ptysById: new Map([[pty.ptyId, pty]]),
    ptyController: () => null,
    restartedClaudePanes: new Map(),
    getClaudeSelectionEpoch: () => 1,
    agyTerminalNotes: new Map(),
    agyPanePlans: async () => {},
    handleByPtyId: new Map(),
    claudeAgentTeams: { holdsHandle: () => false },
    accounts: { getClaudeAccountsSnapshot: snapshotReads },
    store: () => ({ getSettings: () => ({ activeClaudeAccountId: hostAccount }) }),
    isReattachedPty: () => false,
    getPtyRecordForPaneKey: () => pty,
    resolveHostLaunchHome: async () => ({ kind: 'legacy', path: '/tmp/a' }),
    paneOfPty: () => ({ paneKey: PANE_KEY }),
    listClaudePanes: () => [{ pty, session: pane.session }],
    snapshotAgyHostPtys: () => [],
    claudePaneOf: () => ({ pty, session: pane.session }),
    getAgentStatusRowsForPane: () => (row ? [row] : []),
    agyTerminalOf: () => null,
    agyInFront: async () => true,
    forgetAgyInvocation: () => {}
  } as unknown as AutomaticTerminalRuntime)

  const notices: { ptyId: string; text: string | null }[] = []
  const restarted: { ptyId: string; followupPrompt?: string }[] = []
  const paneMover = new AutomaticPaneMover({
    isSwitchingEnabled: () => options?.switchingEnabled ?? true,
    continuesAfterUsageLimit: () => options?.continuesAfterLimit ?? true,
    phaseOf: () => 'done',
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: async (ptyId, session) => {
      restarted.push({ ptyId, followupPrompt: session.followupPrompt })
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
    const limitedPaneKeys = new Set(
      req.cuts.flatMap((c) => (c.subject?.kind === 'terminal' ? [c.subject.paneKey] : []))
    )
    void paneMover.moveAfterSwitch('claude', terminalAdapter, from, {
      limitedPaneKeys,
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

  it('reads zero account snapshots on non-limit turn ends while nothing is cooling', async () => {
    const h = makeClaudeHarness({
      row: makeRow({ mainAgent: { state: 'done', stateStartedAt: NOW - 1000 } })
    })
    h.trigger.observe(movedToDone())
    await flush()
    expect(h.snapshotReads).not.toHaveBeenCalled()
    expect(h.paneAccountSpy).not.toHaveBeenCalled()
    expect(h.hostAccountSpy).not.toHaveBeenCalled()
  })

  it('ignores SSH panes', async () => {
    const h = makeClaudeHarness()
    h.trigger.observe(movedToDone({ workspace: { worktreeId: 'wt-1', sshHostId: 'ssh:box' } }))
    await flush()
    expect(h.switchSpy).not.toHaveBeenCalled()
  })

  it('switches, resumes with continue prompt, and resolves moved silently on real Claude limit', async () => {
    const h = makeClaudeHarness({ continuesAfterLimit: true })
    h.trigger.observe(movedToDone())
    expect(await h.trigger.awaitLimitSwitch(PANE_KEY, NOW - 1000)).toEqual({ outcome: 'moved' })
    expect(h.switchSpy).toHaveBeenCalledTimes(1)
    expect(h.restarted).toEqual([
      { ptyId: PTY_ID, followupPrompt: NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE }
    ])
    expect(h.notices).toEqual([])
  })

  it('resumes without continue prompt when continue-after-limit is off', async () => {
    const h = makeClaudeHarness({ continuesAfterLimit: false })
    h.trigger.observe(movedToDone())
    expect(await h.trigger.awaitLimitSwitch(PANE_KEY, NOW - 1000)).toEqual({ outcome: 'moved' })
    expect(h.restarted).toEqual([{ ptyId: PTY_ID, followupPrompt: undefined }])
  })

  it('emits one in-pane note and returns unmoved reason when no other account exists', async () => {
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
  })

  it('switches host for Agent Teams limit without restarting the team pane and shows team note', async () => {
    const h = makeClaudeHarness({ cannotFollow: true, cannotFollowReason: 'agent-team' })
    h.trigger.observe(movedToDone())
    expect(await h.trigger.awaitLimitSwitch(PANE_KEY, NOW - 1000)).toEqual({ outcome: 'unmoved' })
    expect(h.switchSpy).toHaveBeenCalledTimes(1)
    expect(h.restarted).toEqual([])
    expect(h.notices[0]?.text).toContain('Restart the team')
  })

  it('moves a busy pane on a spent account at normal turn end with no continue prompt', async () => {
    const h = makeClaudeHarness({
      row: makeRow({ mainAgent: { state: 'done', stateStartedAt: NOW - 1000 } }),
      hostAccount: 'acc-b',
      paneAccount: 'acc-a',
      cooldowns: { 'acc-a': NOW + 3600_000 }
    })
    h.trigger.observe(movedToDone({ transition: 'turn-finished' }))
    await flush()
    expect(h.switchSpy).not.toHaveBeenCalled()
    expect(h.restarted).toEqual([{ ptyId: PTY_ID, followupPrompt: undefined }])
  })

  it('moves a limited pane directly when a concurrent switch already moved the host off its account', async () => {
    let setHost!: (next: string | null) => void
    const h = makeClaudeHarness({
      hostAccount: 'acc-a',
      paneAccount: 'acc-a',
      cooldowns: { 'acc-a': NOW + 3600_000 },
      switchImpl: async () => {
        setHost('acc-b')
        return undefined
      }
    })
    setHost = h.setHostAccount
    h.trigger.observe(movedToDone())
    expect(await h.trigger.awaitLimitSwitch(PANE_KEY, NOW - 1000)).toEqual({ outcome: 'moved' })
    expect(h.restarted).toEqual([
      { ptyId: PTY_ID, followupPrompt: NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE }
    ])
  })

  it('moves a busy Antigravity pane at turn end when its account has a group-keyed cooldown', async () => {
    const pty = makePty('pty-agy')
    const agyRow = makeRow({
      agentType: 'antigravity',
      mainAgent: { state: 'done', stateStartedAt: NOW - 1000 }
    })
    const realAgy = createAntigravityAutomaticTerminalAdapter({
      ptysById: new Map([[pty.ptyId, pty]]),
      ptyController: () => null,
      restartedClaudePanes: new Map(),
      getClaudeSelectionEpoch: () => 1,
      agyTerminalNotes: new Map([
        [pty.ptyId, { account: 'user-a@example.com', conversationId: 'conv-1', exit: () => {} }]
      ]),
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
      snapshotAgyHostPtys: () => [pty],
      claudePaneOf: () => null,
      getAgentStatusRowsForPane: () => [agyRow],
      agyTerminalOf: () => ({ pty, session: { key: 'session_id', id: 'conv-1' } }),
      agyInFront: async () => true,
      forgetAgyInvocation: () => {}
    } as unknown as AutomaticTerminalRuntime)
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
      readHookRow: () => agyRow,
      phaseOf: () => 'done',
      readCooldowns: () => ({ 'user-a@example.com:gemini': NOW + 3600_000 }),
      emitPaneNotice: () => {},
      now: () => NOW
    })
    trigger.observe(movedToDone({ transition: 'turn-finished' }))
    await flush()
    expect(restarted).toEqual([{ ptyId: 'pty-agy', followupPrompt: undefined }])
  })
})
