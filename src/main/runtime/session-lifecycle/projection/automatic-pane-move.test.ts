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
import {
  CUSTOM_CLI_AGENT_ID_ENV,
  type CustomCliAgentConfig
} from '#shared/agent-launch/custom-cli-agents'
import type { AgentPhase } from '#shared/agent-status/lifecycle/agent-transitions'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { syncCustomCliProcessConfigs } from '#shared/agent-status/process/custom-cli-process-registry'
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

type ClaudeMoveEntry = {
  ptyId: string
  paneKey: string
  pty: RuntimePtyWorktreeRecord
  row: AgentStatusIpcPayload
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
  let selected = 'acct-b'
  const run = (specs: [string, string, string, true?][], fresh = 'claude') => {
    const entries = specs.map(([ptyId, leaf, id, shared]): ClaudeMoveEntry => ({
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
      }
    }))
    const ptys = new Map(entries.map((e) => [e.ptyId, e.pty]))
    const restarted: string[] = []
    const resumed: (string | undefined)[] = []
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
        restart: async (ptyId, session, current) => {
          if (current && !(await current())) {
            onRestart?.()
            return { ok: false, reason: 'busy' }
          }
          restarted.push(ptyId)
          resumed.push(session.providerSession?.id)
          const next = `${ptyId}-next`
          const entry = entries.find((e) => e.ptyId === ptyId)!
          entry.ptyId = next
          entry.pty = { ...entry.pty, ptyId: next }
          ptys.delete(ptyId)
          ptys.set(next, entry.pty)
          onRestart?.()
          return { ok: true, ptyId: next }
        },
        readUnsentText: async () => false,
        composerHoldsUnsentText: () => false
      },
      {
        getSettings: () => ({ ...getDefaultSettings('/tmp'), claudeManagedAccounts: managed }),
        getAccounts: () => accts(selected),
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
      accounts: { getClaudeAccountsSnapshot: () => accts(selected) },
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
    return {
      moves,
      adapter,
      entries,
      restarted,
      resumed,
      wait: () => new Promise<void>((r) => (onRestart = r))
    }
  }
  const change = (runningSessions: 'restart' | 'ask', from = 'acct-a', to = 'acct-b') => {
    selected = to
    return {
      target: { runtime: 'host' as const },
      before: { state: accts(from), accountId: from },
      after: { state: accts(to), accountId: to },
      runningSessions
    }
  }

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

it('moves a custom agent on the selected account and its latest conversation, never one with its own login', async () => {
  const agent = (
    id: string,
    env: Record<string, string>,
    command = 'claude',
    args = ['--model', 'opus']
  ): CustomCliAgentConfig => ({
    id,
    name: id,
    command,
    args,
    env,
    hookPreset: 'claude-hooks',
    promptInjectionMode: 'argv'
  })
  const agents = [
    agent('claude-work', { CLAUDE_CONFIG_DIR: '~/.claude-work' }),
    agent('claude-gateway', { ANTHROPIC_AUTH_TOKEN: 'gateway-token' }),
    agent('claude-opus', {}),
    agent('claude-outlived', { ANTHROPIC_AUTH_TOKEN: 'gateway-token' }),
    agent('claude-settings', {}, 'claude', ['--settings', '/home/user/glm.json']),
    agent('claude-wrapper', {}, 'claude-glm'),
    agent('claude-mantle', { CLAUDE_CODE_USE_MANTLE: '1' }),
    agent('claude-aws', { CLAUDE_CODE_USE_ANTHROPIC_AWS: '1' }),
    agent('claude-gcp', { CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD: '1' }),
    agent('claude-headers', { ANTHROPIC_CUSTOM_HEADERS: 'Authorization: Bearer token' }),
    agent('claude-keychain', { CLAUDE_SECURESTORAGE_CONFIG_DIR: '/home/user/.claude-keychain' }),
    agent('claude-token', { CLAUDE_CODE_OAUTH_TOKEN: 'setup-token' })
  ]
  syncCustomCliProcessConfigs(agents)
  try {
    const { run, change } = claudeMoveFixture()
    const panes = run([
      ['claude-work', '01', 'own-folder-job'],
      ['claude-gateway', '02', 'gateway-job'],
      ['claude-opus', '03', 'conv-1'],
      ['claude-outlived', '04', 'outlived-job'],
      ['claude-settings', '05', 'settings-job'],
      ['claude-wrapper', '06', 'wrapper-job'],
      ['claude-mantle', '07', 'mantle-job'],
      ['claude-aws', '08', 'aws-job'],
      ['claude-gcp', '09', 'gcp-job'],
      ['claude-headers', '10', 'headers-job'],
      ['claude-keychain', '11', 'keychain-job'],
      ['claude-token', '12', 'token-job']
    ])
    for (const [index, config] of agents.entries()) {
      const { pty, row } = panes.entries[index]!
      pty.launchConfig = {
        agentCommand: [config.command, ...config.args].join(' '),
        agentArgs: config.args.join(' '),
        agentEnv: { ...config.env, [CUSTOM_CLI_AGENT_ID_ENV]: config.id }
      }
      row.agentType = config.id
    }
    // A terminal that outlived the app: only its status row names the agent.
    panes.entries[3]!.pty.launchConfig = null
    const firstMove = panes.wait()
    expect(await panes.moves.move(change('restart'))).toEqual({ restarting: 1, notMoved: 0 })
    await firstMove
    await new Promise((resolve) => setImmediate(resolve))
    panes.entries[2]!.row.providerSession = {
      key: 'session_id',
      id: 'conv-2',
      transcriptPath: '/tmp/claude-acct-b/projects/repo/conv-2.jsonl'
    }
    const secondMove = panes.wait()
    expect(await panes.moves.move(change('restart', 'acct-b', 'acct-a'))).toEqual({
      restarting: 1,
      notMoved: 0
    })
    await secondMove
    expect(panes.restarted).toEqual(['claude-opus', 'claude-opus-next'])
    expect(panes.resumed).toEqual(['conv-1', 'conv-2'])
  } finally {
    syncCustomCliProcessConfigs([])
  }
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

type RacePolicy = 'restart' | 'keep' | 'ask'
const racePane = (
  ptyId: string,
  tab: number,
  leaf: string,
  sessionId: string,
  accountId?: string
): readonly [string, string, string, string?] => [
  ptyId,
  `tab-${tab}:11111111-1111-4111-8111-1111111111${leaf}`,
  sessionId,
  accountId
]

function claudeSwitchRaceFixture(options: {
  slowShell: boolean
  setting?: RacePolicy
  accounts?: readonly string[]
  panes?: readonly (readonly [string, string, string, string?])[]
  pauseFirstRead?: boolean
  onForegroundRead?: (ptyId: string, readIndex: number) => Promise<void> | void
}) {
  const { slowShell, pauseFirstRead, onForegroundRead } = options
  const accountIds = options.accounts ?? ['Z', 'A', 'B', 'C', 'D']
  const paneSpecs = options.panes ?? [racePane('p0', 1, '01', 's1')]
  let setting: RacePolicy = options.setting ?? 'restart'
  const managed = accountIds.map((id) =>
    makeManagedAccount(id, `${id}@example.test`, `/tmp/claude-${id}`)
  )
  let active = accountIds[0]!
  const state = (): ClaudeRateLimitAccountsState => ({
    accounts: managed.map(({ managedAuthPath: home, ...rest }) => ({ ...rest, home })),
    activeAccountId: active,
    activeAccountIdsByRuntime: { host: active, wsl: {} }
  })
  const ptys = new Map<string, RuntimePtyWorktreeRecord>()
  const paneKeys = new Map<string, string>()
  const sessions = new Map<string, { key: 'session_id'; id: string }>()
  const front = new Map<string, string>()
  for (const [ptyId, paneKey, sessionId] of paneSpecs) {
    ptys.set(ptyId, { ...makePty(ptyId), launchAgent: 'claude' })
    paneKeys.set(ptyId, paneKey)
    sessions.set(paneKey, { key: 'session_id', id: sessionId })
    front.set(ptyId, 'claude')
  }
  const launches: string[] = []
  const during: ((nextPtyId: string, sessionId: string) => void)[] = []
  let seq = 0
  let fgReads = 0
  let releaseFirstRead: (() => void) | undefined
  const moves = new ClaudeRunningPaneMoves(
    {
      ptys,
      paneKeyOf: (pty) => paneKeys.get(pty.ptyId) ?? null,
      statusRowsOf: () => [],
      savedSessionOf: (_pty, paneKey) => {
        const providerSession = sessions.get(paneKey)
        return (
          providerSession && {
            paneKey,
            tabId: paneKey.split(':')[0]!,
            worktreeId: 'wt-1',
            agent: 'claude',
            providerSession,
            prompt: '',
            state: 'done',
            capturedAt: 1,
            updatedAt: 1
          }
        )
      },
      isAgentTeamsLead: () => false,
      foregroundName: async (id) => front.get(id) ?? null,
      restartRead: 'retry',
      readForeground: async (id) => {
        const readIndex = ++fgReads
        if (pauseFirstRead && readIndex === 1) {
          await new Promise<void>((resolve) => (releaseFirstRead = resolve))
        }
        await onForegroundRead?.(id, readIndex)
        return front.get(id) === 'claude'
      }
    },
    {
      refusalBeforeStop: () => null,
      readUnsentText: async () => false,
      composerHoldsUnsentText: () => false,
      restart: async (id, nextSession, stillCurrent, beforeStop) => {
        const current = ptys.get(id)
        if (!current || (stillCurrent && !(await stillCurrent())) || !beforeStop?.(current)) {
          return { ok: false, reason: 'busy' }
        }
        ptys.set(id, { ...current, connected: false })
        const nextId = `p-next-${++seq}`
        const sessionId = nextSession.providerSession?.id ?? ''
        launches.push(`${active}/${sessionId}`)
        ptys.set(nextId, { ...makePty(nextId), launchAgent: 'claude' })
        paneKeys.set(nextId, paneKeys.get(id)!)
        front.set(nextId, slowShell ? 'bash' : 'claude')
        during.shift()?.(nextId, sessionId)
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
  for (const [ptyId, paneKey, , accountId] of paneSpecs) {
    moves.restartedPanes.set(ptyId, {
      session: sessions.get(paneKey)!,
      accountId: accountId ?? active
    })
  }
  const pick = (
    to: string,
    opts?: {
      runningSessions?: RacePolicy
      target?: { runtime: 'host' } | { runtime: 'wsl'; distro: string }
    }
  ) => {
    const target = opts?.target ?? { runtime: 'host' as const }
    const before = { state: state(), accountId: active }
    if (target.runtime === 'host') {
      active = to
    }
    return moves.move({
      target,
      before,
      after: { state: state(), accountId: target.runtime === 'host' ? to : active },
      runningSessions: opts && 'runningSessions' in opts ? opts.runningSessions : 'restart'
    })
  }
  const idle = async (ticks = 60) => {
    for (let i = 0; i < ticks; i += 1) {
      await new Promise<void>((r) => setImmediate(r))
    }
  }
  const setSetting = (next: RacePolicy) => {
    setting = next
  }
  const runWhilePlanning = async <T>(whilePaused: () => Promise<T>): Promise<T> => {
    const first = pick('A', { runningSessions: 'restart' })
    await idle(4)
    const pending = whilePaused()
    releaseFirstRead?.()
    const [, result] = await Promise.all([first, pending])
    await idle()
    return result
  }
  return { moves, setSetting, runWhilePlanning, during, launches, pick, idle }
}

it('stops retrying when Keep lands during a Claude host restart or final foreground read', async () => {
  for (const [setting, aPolicy, bPolicy] of [
    ['restart', 'restart', 'keep'],
    ['keep', 'restart', undefined]
  ] as const) {
    const race = claudeSwitchRaceFixture({ slowShell: false, setting })
    race.during.push(() => void race.pick('B', { runningSessions: bPolicy }))
    await race.pick('A', { runningSessions: aPolicy })
    await race.idle()
    expect(race.launches).toEqual(['A/s1'])
    expect(race.moves.restartedPanes.get('p-next-1')?.accountId).toBeUndefined()
  }
  const lateKeep = claudeSwitchRaceFixture({
    slowShell: false,
    onForegroundRead: (_id, readIndex) => {
      if (readIndex === 2) {
        void lateKeep.pick('B', { runningSessions: 'keep' })
      }
    }
  })
  await lateKeep.pick('A')
  await lateKeep.idle()
  expect(lateKeep.launches).toEqual([])
})

it('leaves waiting terminals and splits where they were after Keep', async () => {
  const queued = claudeSwitchRaceFixture({
    slowShell: false,
    panes: [
      racePane('p0', 1, '01', 's0'),
      racePane('p1', 2, '02', 's1'),
      racePane('p2', 1, '03', 's2')
    ]
  })
  queued.during.push(() => void queued.pick('B', { runningSessions: 'keep' }))
  await queued.pick('A')
  await queued.idle()
  expect(queued.launches).toEqual(['A/s0'])
  expect(queued.moves.listPanes().map((p) => p.pty.ptyId)).toEqual(['p1', 'p2', 'p-next-1'])

  const planning = claudeSwitchRaceFixture({ slowShell: false, pauseFirstRead: true })
  await planning.runWhilePlanning(() => planning.pick('B', { runningSessions: 'keep' }))
  expect(planning.launches).toEqual([])
})

it('ignores WSL and same-account switches when tracking the host Keep choice', async () => {
  const wsl = { runtime: 'wsl' as const, distro: 'Ubuntu' }
  for (const [firstPolicy, secondTo, secondOpts, expected] of [
    ['keep', 'C', { runningSessions: 'restart', target: wsl }, ['A/s1']],
    ['keep', 'B', { runningSessions: 'restart' }, ['A/s1']],
    ['restart', 'C', { runningSessions: 'keep', target: wsl }, ['A/s1', 'B/s1']],
    ['restart', 'B', { runningSessions: 'keep' }, ['A/s1', 'B/s1']]
  ] as const) {
    const race = claudeSwitchRaceFixture({ slowShell: false })
    race.during.push(() => {
      void race.pick('B', { runningSessions: firstPolicy })
      void race.pick(secondTo, secondOpts)
    })
    await race.pick('A')
    await race.idle()
    expect(race.launches).toEqual(expected)
  }
})

it('moves to a later Restart after an intervening Keep', async () => {
  const midRestart = claudeSwitchRaceFixture({ slowShell: false })
  midRestart.during.push(() => {
    void midRestart.pick('B', { runningSessions: 'keep' })
    void midRestart.pick('C', { runningSessions: 'restart' })
  })
  await midRestart.pick('A')
  await midRestart.idle()
  expect(midRestart.launches).toEqual(['A/s1', 'C/s1'])

  const planning = claudeSwitchRaceFixture({ slowShell: false, pauseFirstRead: true })
  await planning.runWhilePlanning(() =>
    Promise.all([
      planning.pick('B', { runningSessions: 'keep' }),
      planning.pick('C', { runningSessions: 'restart' })
    ])
  )
  expect(planning.launches).toEqual(['C/s1'])
})

it('keeps summary and launches in agreement when the host setting flips before planning', async () => {
  for (const [initial, flipped, expectedSummary, expectedLaunches] of [
    ['keep', 'restart', undefined, []],
    ['restart', 'keep', { restarting: 1, notMoved: 0 }, ['B/s0', 'B/s1']]
  ] as const) {
    const race = claudeSwitchRaceFixture({
      slowShell: false,
      setting: initial,
      pauseFirstRead: true,
      panes: [racePane('p0', 1, '01', 's0', 'Z'), racePane('p1', 2, '02', 's1', 'A')]
    })
    const secondSummary = await race.runWhilePlanning(() => {
      const second = race.pick('B', { runningSessions: undefined })
      race.setSetting(flipped)
      return second
    })
    expect(secondSummary).toEqual(expectedSummary)
    expect(race.launches).toEqual(expectedLaunches)
  }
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
