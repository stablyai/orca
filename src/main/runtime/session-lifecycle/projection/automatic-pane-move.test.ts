import { readAgentPaneForeground } from './agent-pane-foreground-read'
import { automaticAccountSwitchContinuedSchema } from '#shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import { moveLimitedTerminalPane } from '../../terminal/recovery/terminal-usage-limit-onward'
import { TerminalRunFactsRegister } from '../../terminal/lifecycle/terminal-run-facts'
import { expect, it, vi } from 'vitest'
import type {
  ClaudeManagedAccount,
  ClaudeRateLimitAccountsState
} from '#shared/agent-accounts/managed-account-types'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { AgentPhase } from '../../../../shared/agent-status/lifecycle/agent-transitions'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type {
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import {
  EMPTY_TAIL_LINE_RING,
  EMPTY_TRANSCRIPT_LINE_RING
} from '../../terminal/output/tail/terminal-line-ring'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { AutomaticPaneMover, UNSENT_INPUT } from './automatic-pane-move'
import {
  createClaudeAutomaticTerminalAdapter,
  type AutomaticTerminalRuntime
} from './automatic-terminal-adapters'
import { ClaudeRunningPaneMoves } from './claude-running-pane-account-move'
import { makeMockRuntime } from '../../terminal/recovery/terminal-usage-limit.test-fixture'

function makePty(ptyId: string): RuntimePtyWorktreeRecord {
  return {
    ptyId,
    incarnationId: null,
    worktreeId: 'wt-1',
    connectionId: null,
    runtimeSessionOwned: false,
    isWsl: null,
    wslDistro: null,
    launchConfig: null,
    launchToken: null,
    launchIncarnationId: null,
    launchAgent: null,
    launchCommandAgent: null,
    agentSessionOwners: [],
    foregroundAgent: null,
    connected: true,
    disconnectedAt: null,
    lastExitCode: null,
    lastExitCause: null,
    lastAgentStatus: null,
    lastAgentStatusObservedLive: false,
    lastAgentStatusStartedAtEpochMs: null,
    lastAgentStatusRichInvalidatedAtEpochMs: null,
    lastOscTitle: null,
    lastOscTitleAt: null,
    lastOscTitleEpochMs: null,
    managementTitle: null,
    managementTitleAt: null,
    controllerTitle: null,
    title: null,
    titleUpdatedAt: null,
    lastOutputAt: null,
    tailBuffer: EMPTY_TAIL_LINE_RING,
    tailTranscriptBuffer: EMPTY_TRANSCRIPT_LINE_RING,
    tailTranscriptChars: 0,
    tailPartialLine: '',
    tailPendingAnsi: '',
    tailRedrawCursor: null,
    tailTruncated: false,
    tailLinesTotal: 0,
    tailPreview: '',
    waitBlockedAt: null
  }
}

function makePane(
  ptyId: string,
  paneKey: string,
  sessionId: string | null,
  extra?: Partial<AutomaticSwitchTerminalPane>
): AutomaticSwitchTerminalPane {
  return {
    agent: 'claude',
    pty: makePty(ptyId),
    paneKey,
    session: sessionId ? { key: 'session_id', id: sessionId } : null,
    ...extra
  }
}

it('moves idle panes off the spent account, skips busy/unknown/shared/cannotFollow, and re-checks idle in beforeStop', async () => {
  let hostAccount: string | null = 'acct-b'
  const phases = new Map<string, AgentPhase>([
    ['t1:l1', 'rest'],
    ['t2:l2', 'done'],
    ['t3:l3', 'working'],
    ['t4:l4', 'needs-you'],
    ['t5:l5', 'rest'],
    ['t6:l6', 'rest'],
    ['t7:l7', 'rest'],
    ['t8:l8', 'rest'],
    ['t9:l9', 'rest']
  ])
  const accounts = new Map<string, string | null | undefined>([
    ['p1', 'acct-a'],
    ['p2', 'acct-a'],
    ['p3', 'acct-a'],
    ['p4', 'acct-a'],
    ['p5', undefined],
    ['p6', 'acct-a'],
    ['p7', 'acct-a'],
    ['p8', 'acct-a'],
    ['p9', 'acct-a']
  ])
  const panes = [
    makePane('p1', 't1:l1', 's1'),
    makePane('p2', 't2:l2', 's2'),
    makePane('p3', 't3:l3', 's3'),
    makePane('p4', 't4:l4', 's4'),
    makePane('p5', 't5:l5', 's5'),
    makePane('p6', 't6:l6', 'shared'),
    makePane('p7', 't7:l7', 'shared'),
    makePane('p8', 't8:l8', 's8', { cannotFollow: true }),
    makePane('p9', 't9:l9', 's9')
  ]
  const restarted: string[] = []
  const noted = new Map<string, string | null | undefined>()
  const adapter: AutomaticSwitchTerminalAdapter = {
    agents: ['claude'],
    resumes: true,
    hostAccount: () => hostAccount,
    panes: async () => panes,
    paneAccount: (pane) => accounts.get(pane.pty.ptyId),
    noteRestarted: (ptyId, acct) => {
      noted.set(ptyId, acct)
      accounts.set(ptyId, acct)
    }
  }
  const mover = new AutomaticPaneMover({
    isSwitchingEnabled: () => true,
    phaseOf: (key) => phases.get(key) ?? 'rest',
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: async (ptyId, _session, stillCurrent, beforeStop) => {
      if (ptyId === 'p9') {
        phases.set('t9:l9', 'working')
      }
      if (!(await stillCurrent()) || !beforeStop(makePty(ptyId))) {
        return { ok: false, reason: 'busy' }
      }
      restarted.push(ptyId)
      return { ok: true, ptyId: `${ptyId}-next` }
    }
  })

  await Promise.all(panes.map((pane) => mover.movePane('claude', adapter, pane)))
  expect(restarted).toEqual(['p1', 'p2'])
  expect(noted.get('p1-next')).toBe('acct-b')
  expect(noted.get('p2-next')).toBe('acct-b')

  hostAccount = 'acct-c'
  panes.splice(0, 2, makePane('p1-next', 't1:l1', 's1'), makePane('p2-next', 't2:l2', 's2'))
  const beforeSecond = restarted.length
  await Promise.all(panes.slice(0, 2).map((pane) => mover.movePane('claude', adapter, pane)))
  expect(restarted.slice(beforeSecond)).toEqual(['p1-next', 'p2-next'])
  expect(noted.get('p1-next-next')).toBe('acct-c')
  expect(noted.get('p2-next-next')).toBe('acct-c')
})

it.each([
  ['a screen still catching up', true, null],
  ['the last read before the stop', false, UNSENT_INPUT]
] as const)(
  'keeps a pane whose unsent text shows only on %s',
  async (_case, unsentRead, stopRefusal) => {
    let refusal: typeof UNSENT_INPUT | null = null
    const held: string[] = []
    const mover = new AutomaticPaneMover({
      isSwitchingEnabled: () => true,
      phaseOf: () => 'done',
      restartRefusalBeforeStop: () => refusal,
      readUnsentText: async () => unsentRead,
      onHeldForUnsentText: (_provider, pane) => held.push(pane.paneKey),
      restartAgentPaneInPlace: async (ptyId, _session, stillCurrent, beforeStop) => {
        const current = await stillCurrent()
        refusal = stopRefusal
        return current && beforeStop(makePty(ptyId))
          ? { ok: true, ptyId: `${ptyId}-next` }
          : { ok: false, reason: 'busy' }
      }
    })
    const adapter: AutomaticSwitchTerminalAdapter = {
      agents: ['claude'],
      resumes: true,
      hostAccount: () => 'acct-b',
      panes: async () => [],
      paneAccount: () => 'acct-a'
    }

    expect(await mover.movePane('claude', adapter, makePane('p1', 't1:l1', 's1'))).toEqual({
      moved: false,
      reason: UNSENT_INPUT
    })
    expect(held).toEqual(['t1:l1'])
  }
)

function makeManagedAccount(
  id: string,
  email: string,
  managedAuthPath: string
): ClaudeManagedAccount {
  return {
    id,
    email,
    managedAuthPath,
    authMethod: 'subscription-oauth',
    createdAt: 0,
    updatedAt: 0,
    lastAuthenticatedAt: 0
  }
}

function claudeMoveFixture() {
  const managed: ClaudeManagedAccount[] = [
    makeManagedAccount('acct-a', 'a@example.test', '/tmp/claude-acct-a'),
    makeManagedAccount('acct-b', 'b@example.test', '/tmp/claude-acct-b')
  ]
  const accts = (id: string): ClaudeRateLimitAccountsState => ({
    accounts: managed.map((m) => ({
      id: m.id,
      email: m.email,
      authMethod: m.authMethod,
      createdAt: m.createdAt,
      updatedAt: m.updatedAt,
      lastAuthenticatedAt: m.lastAuthenticatedAt,
      home: m.managedAuthPath
    })),
    activeAccountId: id,
    activeAccountIdsByRuntime: { host: id, wsl: {} }
  })
  const key = (n: string) => `tab-1:11111111-1111-4111-8111-1111111111${n}`
  const run = (specs: [string, string, string, true?][], fresh = 'claude') => {
    const entries = specs.map(([ptyId, leaf, id, shared]) => ({
      ptyId,
      paneKey: key(leaf),
      pty: makePty(ptyId),
      row: {
        state: 'done',
        prompt: '',
        agentType: 'claude',
        paneKey: key(leaf),
        connectionId: null,
        receivedAt: 1,
        stateStartedAt: 1,
        ...(shared ? { executionHost: 'shared' as const } : {}),
        providerSession: {
          key: 'session_id',
          id,
          transcriptPath: `/tmp/claude-acct-a/projects/repo/${id}.jsonl`
        }
      } satisfies AgentStatusIpcPayload
    }))
    const ptys = new Map(entries.map((e) => [e.ptyId, e.pty]))
    const restarted: string[] = []
    let onRestart: (() => void) | undefined
    const moves = new ClaudeRunningPaneMoves(
      {
        ptys,
        paneKeyOf: (pty) => entries.find((e) => e.ptyId === pty.ptyId)?.paneKey ?? null,
        statusRowsOf: (k) => entries.filter((e) => e.paneKey === k).map((e) => e.row),
        savedSessionOf: () => undefined,
        isAgentTeamsLead: () => false,
        foregroundName: async () => 'claude',
        restartRead: 'retry',
        readForeground: (id, agent, mode) =>
          readAgentPaneForeground(
            {
              getForegroundProcess: async () => 'claude',
              confirmForegroundProcess: async () => fresh
            },
            id,
            agent,
            mode
          )
      },
      {
        refusalBeforeStop: () => null,
        restart: async (ptyId, _session, current) => {
          if (current && !(await current())) {
            onRestart?.()
            return { ok: false, reason: 'busy' }
          }
          restarted.push(ptyId)
          onRestart?.()
          return { ok: true, ptyId: `${ptyId}-next` }
        },
        readUnsentText: async () => false,
        composerHoldsUnsentText: () => false
      },
      {
        getSettings: () => ({ ...getDefaultSettings('/tmp'), claudeManagedAccounts: managed }),
        getAccounts: () => accts('acct-b'),
        tellWindowPaneHeld: () => {}
      }
    )
    const runtime: AutomaticTerminalRuntime = {
      ptysById: ptys,
      ptyController: () => null,
      restartedClaudePanes: moves.restartedPanes,
      getClaudeSelectionEpoch: () => moves.selectionEpoch,
      agyTerminalNotes: new Map(),
      agyPanePlans: async () => undefined,
      handleByPtyId: new Map(),
      claudeAgentTeams: { holdsHandle: () => false },
      accounts: { getClaudeAccountsSnapshot: () => accts('acct-b') },
      store: () => undefined,
      isReattachedPty: () => false,
      getPtyRecordForPaneKey: (k) => entries.find((e) => e.paneKey === k)?.pty,
      paneOfPty: (pty) => ({
        paneKey: pty ? (entries.find((e) => e.ptyId === pty.ptyId)?.paneKey ?? null) : null
      }),
      listClaudePanes: () => moves.listPanes(),
      snapshotAgyHostPtys: () => [],
      claudePaneOf: (r) => moves.paneOf(r),
      getAgentStatusRowsForPane: (k) => entries.filter((e) => e.paneKey === k).map((e) => e.row),
      agyTerminalOf: () => null,
      agyInFront: async () => false,
      forgetAgyInvocation: () => {}
    }
    const adapter = createClaudeAutomaticTerminalAdapter(runtime)
    return { moves, adapter, restarted, wait: () => new Promise<void>((r) => (onRestart = r)) }
  }
  const change = (runningSessions: 'restart' | 'ask') => ({
    target: { runtime: 'host' as const },
    before: { state: accts('acct-a'), accountId: 'acct-a' },
    after: { state: accts('acct-b'), accountId: 'acct-b' },
    runningSessions
  })

  return { run, change, key }
}

it('leaves an editor in the terminal when Claude exits between listing and the first stop', async () => {
  const { run, change } = claudeMoveFixture()
  const pane = run([['pty-own', '02', 'own-job']], 'nvim')
  const done = pane.wait()
  await pane.moves.move(change('restart'))
  await done
  expect(pane.restarted).toEqual([])
})

it('skips shared Claude viewers in host moves while keeping holder counts, ordinary neighbor moves, and adapter cannotFollow', async () => {
  const { run, change, key } = claudeMoveFixture()
  const alone = run([['pty-shared', '01', 'shared-job', true]])
  expect(await alone.moves.move(change('ask'))).toBeUndefined()
  expect(await alone.moves.move(change('restart'))).toBeUndefined()
  expect(alone.restarted).toEqual([])

  const mixed = run([
    ['pty-shared', '01', 'shared-job', true],
    ['pty-own', '02', 'own-job'],
    ['pty-dup', '03', 'shared-job']
  ])
  const done = mixed.wait()
  expect(await mixed.moves.move(change('restart'))).toEqual({ restarting: 1, notMoved: 1 })
  await done
  expect(mixed.restarted).toEqual(['pty-own'])
  const [shared, own] = [mixed.adapter.paneForKey!(key('01')), mixed.adapter.paneForKey!(key('02'))]
  expect([shared?.session?.id, shared?.cannotFollow]).toEqual(['shared-job', true])
  expect([own?.session?.id, own?.cannotFollow]).toEqual(['own-job', undefined])
})

function claudeSwitchRaceFixture(
  slowShell: boolean,
  setting: 'restart' | 'keep' | 'ask' = 'restart'
) {
  const managed = ['Z', 'A', 'B', 'C', 'D'].map((id) =>
    makeManagedAccount(id, `${id}@example.test`, `/tmp/claude-${id}`)
  )
  let active = 'Z'
  const state = (): ClaudeRateLimitAccountsState => ({
    accounts: managed.map((m) => ({
      id: m.id,
      email: m.email,
      authMethod: m.authMethod,
      createdAt: m.createdAt,
      updatedAt: m.updatedAt,
      lastAuthenticatedAt: m.lastAuthenticatedAt,
      home: m.managedAuthPath
    })),
    activeAccountId: active,
    activeAccountIdsByRuntime: { host: active, wsl: {} }
  })
  const ptys = new Map<string, RuntimePtyWorktreeRecord>([
    ['p0', { ...makePty('p0'), launchAgent: 'claude' }]
  ])
  const front = new Map<string, string>([['p0', 'claude']])
  const launches: string[] = []
  const during: ((nextPtyId: string) => void)[] = []
  let seq = 0
  const session = { key: 'session_id' as const, id: 's1' }
  const moves = new ClaudeRunningPaneMoves(
    {
      ptys,
      paneKeyOf: () => 'tab-1:11111111-1111-4111-8111-111111111101',
      statusRowsOf: () => [],
      savedSessionOf: () => ({
        paneKey: 'tab-1:11111111-1111-4111-8111-111111111101',
        tabId: 'tab-1',
        worktreeId: 'wt-1',
        agent: 'claude',
        providerSession: session,
        prompt: '',
        state: 'done',
        capturedAt: 1,
        updatedAt: 1
      }),
      isAgentTeamsLead: () => false,
      foregroundName: async (id) => front.get(id) ?? null,
      restartRead: 'retry',
      readForeground: async (id) => front.get(id) === 'claude'
    },
    {
      refusalBeforeStop: () => null,
      readUnsentText: async () => false,
      composerHoldsUnsentText: () => false,
      restart: async (id, nextSession, stillCurrent, beforeStop) => {
        const current = ptys.get(id)
        if (
          !current ||
          (stillCurrent && !(await stillCurrent())) ||
          (beforeStop && !beforeStop(current))
        ) {
          return { ok: false, reason: 'busy' }
        }
        ptys.set(id, { ...current, connected: false })
        const nextId = `p${++seq}`
        launches.push(`${active}/${nextSession.providerSession?.id ?? ''}`)
        ptys.set(nextId, { ...makePty(nextId), launchAgent: 'claude' })
        front.set(nextId, slowShell ? 'bash' : 'claude')
        during.shift()?.(nextId)
        return { ok: true, ptyId: nextId }
      }
    },
    {
      getSettings: () => ({
        ...getDefaultSettings('/tmp'),
        claudeManagedAccounts: managed,
        claudeAccountSwitchRunningSessions: setting
      }),
      getAccounts: state,
      tellWindowPaneHeld: () => {}
    }
  )
  moves.restartedPanes.set('p0', { session, accountId: 'Z' })
  const pick = (to: string, runningSessions: 'restart' | 'keep' | 'ask' = 'restart') => {
    const before = { state: state(), accountId: active }
    active = to
    return moves.move({
      target: { runtime: 'host' },
      before,
      after: { state: state(), accountId: to },
      runningSessions
    })
  }
  const idle = async () => {
    for (let i = 0; i < 40; i += 1) {
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
  }
  const close = (ptyId: string) => {
    const pty = ptys.get(ptyId)
    if (pty) {
      ptys.set(ptyId, { ...pty, connected: false })
    }
  }
  return { moves, close, during, launches, pick, idle }
}

it('follows overlapping Claude switches past three on a slow shell, stops on Keep, and ends when idle or closed', async () => {
  const four = claudeSwitchRaceFixture(true)
  four.during.push(
    () => void four.pick('B'),
    () => void four.pick('C'),
    () => void four.pick('D')
  )
  await four.pick('A')
  await four.idle()
  expect(four.launches).toEqual(['A/s1', 'B/s1', 'C/s1', 'D/s1'])
  expect(four.moves.listPanes().map((p) => p.pty.ptyId)).toEqual(['p4'])

  const kept = claudeSwitchRaceFixture(false)
  kept.during.push(() => void kept.pick('B', 'keep'))
  await kept.pick('A')
  await kept.idle()
  expect(kept.launches).toEqual(['A/s1'])
  expect(kept.moves.listPanes().map((p) => p.pty.ptyId)).toEqual(['p1'])

  const unchanged = claudeSwitchRaceFixture(true)
  await unchanged.pick('A')
  await unchanged.idle()
  expect(unchanged.launches).toEqual(['A/s1'])
  expect(unchanged.moves.listPanes().map((p) => p.pty.ptyId)).toEqual(['p1'])

  const closed = claudeSwitchRaceFixture(true)
  closed.during.push((nextPtyId) => {
    closed.close(nextPtyId)
    void closed.pick('B')
  })
  await closed.pick('A')
  await closed.idle()
  expect(closed.launches).toEqual(['A/s1'])
  expect(closed.moves.listPanes()).toEqual([])
})

it.each([
  ['shared viewer', null, null, 'shared_session'],
  ['team lead', null, null, 'team_lead'],
  ['missing session', null, null, 'missing_session'],
  ['member exits', null, 'claude', 'foreground_retry_recovered'],
  ['member stays unreadable', null, null, 'foreground_unknown'],
  ['inside tmux', 'tmux', 'claude', 'foreground_tmux'],
  ['bare version', '2.0.1', null, 'foreground_other'],
  ['another program', 'vim', 'claude', 'foreground_other'],
  ['person types', null, 'claude', UNSENT_INPUT],
  ['command during first read', 'claude', null, 'new_input'],
  ['command during retry', null, 'claude', 'new_input'],
  ['process replaced', null, 'claude', 'superseded'],
  ['launch replaced during holder check', 'claude', null, 'superseded'],
  ['launch replaced', null, 'claude', 'superseded']
] as const)(
  'reports the terminal continuation outcome for %s',
  async (scenario, first, next, expected) => {
    const pane = makePane('p1', 't1:l1', scenario === 'missing session' ? null : 's1')
    let typed = false
    const facts = new TerminalRunFactsRegister()
    let current = pane.pty
    let sampled = false
    const controller = {
      write: () => false,
      kill: () => false,
      getForegroundProcess: async () => (sampled ? 'claude' : 'unrecognized'),
      confirmForegroundProcess: async () => {
        if (scenario === (sampled ? 'command during retry' : 'command during first read')) {
          facts.recordInput('p1', 'driving', '\x1asleep 30\r')
        }
        if (sampled) {
          return next
        }
        sampled = true
        typed = scenario === 'person types'
        if (scenario === 'process replaced') {
          current = { ...pane.pty, incarnationId: 'new' }
        }
        if (scenario === 'launch replaced') {
          pane.pty.launchToken = 'replacement'
        }
        return first
      }
    }
    const runtime = makeMockRuntime(pane.pty, {
      ptyController: () => controller,
      handleByPtyId: new Map([['p1', 'handle']]),
      claudeAgentTeams: { holdsHandle: () => scenario === 'team lead' },
      claudePaneOf: () => ({
        pty: pane.pty,
        session: pane.session,
        ...(scenario === 'shared viewer' && { cannotFollow: true })
      })
    })
    const adapter = createClaudeAutomaticTerminalAdapter(runtime)
    const mover = new AutomaticPaneMover({
      isSwitchingEnabled: () => true,
      phaseOf: () => 'done',
      restartRefusalBeforeStop: () => null,
      readUnsentText: async () => typed,
      readTypedInputRevision: (id: string) => facts.readTypedInputRevision(id),
      restartAgentPaneInPlace: async (_id, _session, stillCurrent, beforeStop) =>
        (await stillCurrent()) && beforeStop(current)
          ? { ok: true, ptyId: 'replacement', followupAccepted: Promise.resolve(true) }
          : { ok: false, reason: 'busy' }
    })
    vi.useFakeTimers()
    try {
      const move = moveLimitedTerminalPane({
        pendingOnwardByPane: new Map(),
        originalId: pane.paneKey,
        originalCut: { turnItemId: 'turn', turnEndedAt: 1, chain: 0 },
        hop: 0,
        adapter: {
          provider: 'claude',
          label: 'Claude',
          after: () => 0,
          idle: () => true,
          stateKey: () => '',
          switch: async () => undefined,
          terminal: {
            ...adapter,
            hostAccount: () => 'b',
            paneAccount: () => 'a',
            panes: async () => [pane]
          }
        },
        pane: adapter.paneForKey!(pane.paneKey)!,
        account: 'a',
        limit: {},
        mover,
        deadline: 5000,
        deps: { now: () => 0, readCooldowns: () => undefined }
      })
      if (scenario === 'launch replaced during holder check') {
        pane.pty.launchToken = 'replacement'
      }
      await vi.runAllTimersAsync()
      const result = await move
      expect(result.outcome).toBe(scenario === 'member exits' ? 'moved' : 'unmoved')
      expect(result.reason).toBe(expected)
    } finally {
      vi.useRealTimers()
    }
  }
)

it('requires a closed reason for every missed terminal continuation', () => {
  const missed = { surface: 'terminal', provider: 'claude', result: 'not_continued', hop: 0 }
  const recovered = {
    ...missed,
    result: 'turn_started',
    recover_ms_bucket: '<10s',
    reason: 'foreground_retry_recovered'
  }
  const schema = automaticAccountSwitchContinuedSchema
  expect(
    schema.safeParse({ ...missed, result: 'failed_other', reason: 'request_refused' }).success
  ).toBe(true)
  expect(schema.safeParse(missed).success).toBe(false)
  for (const reason of ['launch_foreground_shell', 'launch_foreground_unknown']) {
    expect(schema.safeParse({ ...missed, reason }).success).toBe(true)
  }
  expect(schema.safeParse({ ...missed, reason: 'launch_foreground' }).success).toBe(false)
  expect(schema.safeParse({ ...missed, reason: 'private command' }).success).toBe(false)
  expect(schema.safeParse({ ...missed, reason: recovered.reason }).success).toBe(false)
  expect(schema.safeParse({ ...missed, reason: 'unsent_input' }).success).toBe(true)
  expect(schema.safeParse(recovered).success).toBe(true)
  expect(schema.safeParse({ ...recovered, reason: 'foreground_other' }).success).toBe(false)
})
