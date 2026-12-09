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
      store: () => ({ getSettings: () => ({ activeClaudeAccountId: hostAccount }) }),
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
      restarted.push({ ptyId, followupPrompt: s.followupPrompt })
      const nextPtyId = `${ptyId}-next`
      currentPane = { ...currentPane, pty: makePty(nextPtyId) }
      return { ok: true, ptyId: nextPtyId }
    }
  })
  const paneAccountSpy = vi.fn((candidate: AutomaticSwitchTerminalPane) =>
    candidate.pty.ptyId === currentPane.pty.ptyId ? currentPaneAccount : paneAccount
  )
  const hostAccountSpy = vi.fn(() => hostAccount)
  const terminalAdapter = {
    ...realClaude,
    panes: async () => [currentPane],
    paneForKey: (key: string) => (key === PANE_KEY ? currentPane : null),
    paneAccount: paneAccountSpy,
    hostAccount: hostAccountSpy,
    paneStillMoves: () => true,
    noteRestarted: (_ptyId: string, nextAccount: string | null | undefined) => {
      currentPaneAccount = nextAccount
    }
  }
  let cooldowns = options?.cooldowns
  const switchSpy = vi.fn(async (req: { cuts: readonly AutomaticAccountSwitchCut[] }) => {
    if (options?.switchImpl) {
      return options.switchImpl(req.cuts)
    }
    hostAccount = 'acc-b'
    // The committed switch records the spent account's cooldown, as the real one does.
    cooldowns = { ...cooldowns, 'acc-a': NOW + 3600_000 }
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
    readHookRow: () => row ?? null,
    phaseOf: () => 'done',
    readCooldowns: () => cooldowns,
    now: () => NOW
  })
  return {
    trigger,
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

  it('switches, resumes with continue prompt (or none when off), and resolves moved silently', async () => {
    const h = makeClaudeHarness({ continuesAfterLimit: true })
    h.trigger.observe(movedToDone())
    const moved = { outcome: 'moved', continued: true }
    expect(await h.trigger.awaitLimitSwitch(PANE_KEY, NOW - 1000)).toEqual(moved)
    expect(h.switchSpy).toHaveBeenCalledTimes(1)
    expect(h.restarted).toEqual([
      { ptyId: PTY_ID, followupPrompt: NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE }
    ])

    const off = makeClaudeHarness({ continuesAfterLimit: false })
    off.trigger.observe(movedToDone())
    expect(await off.trigger.awaitLimitSwitch(PANE_KEY, NOW - 1000)).toEqual({
      outcome: 'moved',
      continued: false
    })
    expect(off.restarted).toEqual([{ ptyId: PTY_ID, followupPrompt: undefined }])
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

  it('leaves a pane whose turn ended normally on a spent account, and moves a limited pane after a concurrent switch', async () => {
    const normal = makeClaudeHarness({
      row: makeRow({ mainAgent: { state: 'done', stateStartedAt: NOW - 1000 } }),
      hostAccount: 'acc-b',
      paneAccount: 'acc-a',
      cooldowns: { 'acc-a': NOW + 3600_000 }
    })
    normal.trigger.observe(movedToDone({ transition: 'turn-finished' }))
    await flush()
    expect(normal.switchSpy).not.toHaveBeenCalled()
    // A restart drops the terminal's scrollback: only the pane that hit the limit pays it.
    expect(normal.restarted).toEqual([])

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

  it('moves an Antigravity pane only when its own turn ended on quota, and skips fleet inventory for unmovable team panes', async () => {
    const pty = makePty('pty-agy')
    let agyRow = makeRow({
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
    let continues = true
    const paneMover = new AutomaticPaneMover({
      isSwitchingEnabled: () => true,
      continuesAfterUsageLimit: () => continues,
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
    expect(restarted).toEqual([])

    agyRow = makeRow({
      agentType: 'antigravity',
      lastAssistantMessage: 'RESOURCE_EXHAUSTED (code 429): Individual quota reached.',
      mainAgent: { state: 'done', stateStartedAt: NOW - 500, outcome: 'failure' }
    })
    const quotaRow = agyRow
    trigger.observe(movedToDone())
    // A newer turn before the queued move runs is not the one that hit the limit.
    agyRow = makeRow({
      agentType: 'antigravity',
      stateStartedAt: NOW - 100,
      mainAgent: { state: 'done', stateStartedAt: NOW - 100 }
    })
    await flush()
    expect(restarted).toEqual([])

    agyRow = { ...quotaRow, stateStartedAt: NOW - 50 }
    trigger.observe(movedToDone())
    await flush()
    expect(restarted).toEqual([
      { ptyId: 'pty-agy', followupPrompt: NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE }
    ])
    expect(trigger.awaitLimitSwitch(PANE_KEY, NOW - 50)).not.toBeNull()

    // Not continuing, the worker rested: its report must not wait on a restart that clears its row.
    continues = false
    agyRow = { ...quotaRow, stateStartedAt: NOW - 25 }
    trigger.observe(movedToDone())
    expect(trigger.awaitLimitSwitch(PANE_KEY, NOW - 25)).toBeNull()
    await flush()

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
        return { ok: true, ptyId: nextPtyId }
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
    let cooldowns: Record<string, number> | undefined
    const switchSpy = vi.fn(async (req: { cuts: readonly AutomaticAccountSwitchCut[] }) => {
      await Promise.resolve()
      host = 'acc-b'
      cooldowns = { 'acc-a': NOW + 3600_000 }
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
      readCooldowns: () => cooldowns,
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
})
