import { expect, it } from 'vitest'
import type { ClaudeRateLimitAccountsState } from '../../../../shared/agent-accounts/managed-account-types'
import type { AgentPhase } from '../../../../shared/agent-status/lifecycle/agent-transitions'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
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
import { createClaudeAutomaticTerminalAdapter } from './automatic-terminal-adapters'
import { ClaudeRunningPaneMoves } from './claude-running-pane-account-move'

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
])('keeps a pane whose unsent text shows only on %s', async (_case, unsentRead, stopRefusal) => {
  let refusal: string | null = null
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
})

it('leaves a shared Claude viewer alone in host and automatic moves while moving an ordinary pane beside it once', async () => {
  const sharedPty = { ...makePty('pty-shared'), launchAgent: 'claude' as const }
  const ownPty = { ...makePty('pty-own'), launchAgent: 'claude' as const }
  const sharedKey = 't-shared:l-shared'
  const ownKey = 't-own:l-own'
  const homeA = '/tmp/claude-acct-a'
  const homeB = '/tmp/claude-acct-b'
  const accounts = (activeAccountId: string): ClaudeRateLimitAccountsState => ({
    accounts: [
      {
        id: 'acct-a',
        email: 'a@example.test',
        home: homeA,
        authMethod: 'subscription-oauth',
        createdAt: 1,
        updatedAt: 1,
        lastAuthenticatedAt: 1
      },
      {
        id: 'acct-b',
        email: 'b@example.test',
        home: homeB,
        authMethod: 'subscription-oauth',
        createdAt: 1,
        updatedAt: 1,
        lastAuthenticatedAt: 1
      }
    ],
    activeAccountId,
    activeAccountIdsByRuntime: { host: activeAccountId, wsl: {} }
  })
  const rowsByKey = new Map<string, AgentStatusIpcPayload[]>([
    [
      sharedKey,
      [
        {
          state: 'done',
          prompt: '',
          agentType: 'claude',
          paneKey: sharedKey,
          connectionId: null,
          receivedAt: 1,
          stateStartedAt: 1,
          executionHost: 'shared',
          providerSession: {
            key: 'session_id',
            id: 'shared-job',
            transcriptPath: `${homeA}/projects/repo/shared-job.jsonl`
          }
        }
      ]
    ],
    [
      ownKey,
      [
        {
          state: 'done',
          prompt: '',
          agentType: 'claude',
          paneKey: ownKey,
          connectionId: null,
          receivedAt: 1,
          stateStartedAt: 1,
          providerSession: {
            key: 'session_id',
            id: 'own-job',
            transcriptPath: `${homeA}/projects/repo/own-job.jsonl`
          }
        }
      ]
    ]
  ])
  const ptys = new Map<string, RuntimePtyWorktreeRecord>([
    [sharedPty.ptyId, sharedPty],
    [ownPty.ptyId, ownPty]
  ])
  const paneKeyOf = (pty: RuntimePtyWorktreeRecord) =>
    pty.ptyId === sharedPty.ptyId ? sharedKey : ownKey

  const makeMoves = (restarted: string[]) =>
    new ClaudeRunningPaneMoves(
      {
        ptys,
        paneKeyOf,
        statusRowsOf: (key) => rowsByKey.get(key) ?? [],
        savedSessionOf: () => undefined,
        isAgentTeamsLead: () => false,
        foregroundName: async () => 'claude',
        readForeground: async () => true
      },
      {
        refusalBeforeStop: () => null,
        restart: async (ptyId) => {
          restarted.push(ptyId)
          return { ok: true, ptyId: `${ptyId}-next` }
        },
        readUnsentText: async () => false,
        composerHoldsUnsentText: () => false
      },
      {
        getSettings: () =>
          ({
            claudeAccountSwitchRunningSessions: 'restart',
            claudeManagedAccounts: [
              { id: 'acct-a', email: 'a@example.test', managedAuthPath: homeA },
              { id: 'acct-b', email: 'b@example.test', managedAuthPath: homeB }
            ]
          }) as never,
        getAccounts: () => accounts('acct-b'),
        tellWindowPaneHeld: () => {}
      }
    )

  const hostRestarted: string[] = []
  const hostMoves = makeMoves(hostRestarted)
  const summary = await hostMoves.move({
    target: { runtime: 'host' },
    before: { state: accounts('acct-a'), accountId: 'acct-a' },
    after: { state: accounts('acct-b'), accountId: 'acct-b' },
    runningSessions: 'restart'
  })
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(summary).toEqual({ restarting: 1, notMoved: 1 })
  expect(hostRestarted).toEqual([ownPty.ptyId])

  const autoMoves = makeMoves([])
  const adapter = createClaudeAutomaticTerminalAdapter({
    ptysById: ptys,
    ptyController: () => ({ getForegroundProcess: async () => 'claude' }) as never,
    restartedClaudePanes: autoMoves.restartedPanes,
    getClaudeSelectionEpoch: () => autoMoves.selectionEpoch,
    agyTerminalNotes: new Map(),
    agyPanePlans: async () => undefined,
    handleByPtyId: new Map(),
    claudeAgentTeams: { holdsHandle: () => false },
    accounts: { getClaudeAccountsSnapshot: () => accounts('acct-b') },
    store: () =>
      ({
        getSettings: () => ({
          activeClaudeManagedAccountId: 'acct-b',
          claudeManagedAccounts: [
            { id: 'acct-a', email: 'a@example.test', managedAuthPath: homeA },
            { id: 'acct-b', email: 'b@example.test', managedAuthPath: homeB }
          ]
        })
      }) as never,
    isReattachedPty: () => false,
    getPtyRecordForPaneKey: (key) => (key === sharedKey ? sharedPty : ownPty),
    paneOfPty: (pty) => ({ paneKey: pty ? paneKeyOf(pty) : null }),
    listClaudePanes: () => autoMoves.listPanes(),
    snapshotAgyHostPtys: () => [],
    claudePaneOf: (record) => autoMoves.paneOf(record),
    getAgentStatusRowsForPane: (key) => rowsByKey.get(key) ?? [],
    getAgentStatusRowsForSessionId: (id) =>
      [...rowsByKey.values()].flat().filter((row) => row.providerSession?.id === id),
    agyTerminalOf: () => null,
    agyInFront: async () => false,
    forgetAgyInvocation: () => {}
  })
  const autoRestarted: string[] = []
  const mover = new AutomaticPaneMover({
    isSwitchingEnabled: () => true,
    phaseOf: () => 'rest',
    restartRefusalBeforeStop: () => null,
    readUnsentText: async () => false,
    restartAgentPaneInPlace: async (ptyId, _session, stillCurrent, beforeStop) => {
      if (!(await stillCurrent()) || !beforeStop(ptys.get(ptyId)!)) {
        return { ok: false, reason: 'busy' }
      }
      autoRestarted.push(ptyId)
      return { ok: true, ptyId: `${ptyId}-next` }
    }
  })

  expect(
    await mover.movePane('claude', adapter, adapter.paneForKey!(sharedKey)!, { target: 'acct-b' })
  ).toEqual({
    moved: false,
    reason: 'cannot_follow'
  })
  expect(
    await mover.movePane('claude', adapter, adapter.paneForKey!(ownKey)!, { target: 'acct-b' })
  ).toEqual({
    moved: true,
    ptyId: `${ownPty.ptyId}-next`,
    followupAccepted: undefined
  })
  expect(autoRestarted).toEqual([ownPty.ptyId])
})
