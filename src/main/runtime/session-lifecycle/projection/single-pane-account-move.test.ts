import { expect, it, vi } from 'vitest'
import type { AgentPhase } from '../../../../shared/agent-status/lifecycle/agent-transitions'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { groupManualAccountSwitchBlocked } from '../../../../shared/agent-accounts/manual-account-switch-types'
import {
  commitManagedDataPaneProfile,
  forgetManagedDataPaneProfile,
  noteManagedDataLaunchProfile
} from '../../../managed-data-accounts/managed-data-pane-profiles'
import { retireStructuredAgentSessionChildOnOtherAccount } from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-outgrown-retirement'
import type {
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { createCodexAutomaticTerminalAdapter } from './codex-automatic-terminal-adapter'
import { createManagedDataAutomaticTerminalAdapter } from './managed-data-automatic-terminal-adapter'
import { DeferredPaneAccountMoveTracker } from './deferred-pane-account-move'
import {
  classifyPaneForAccountMove,
  hasTerminalPaneUnsentDraft,
  moveSingleAgentPane,
  type SinglePaneAccountMoveDeps
} from './single-pane-account-move'

function makePty(ptyId: string, incarnationId = 'inc-1'): RuntimePtyWorktreeRecord {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial test stub; only accessed fields are populated.
  return {
    ptyId,
    incarnationId,
    worktreeId: 'wt-1',
    connectionId: null,
    isWsl: null,
    wslDistro: null,
    connected: true
  } as RuntimePtyWorktreeRecord
}

function makeStatusRow(
  paneKey: string,
  agentType: AgentStatusIpcPayload['agentType'],
  sessionId: string | null,
  state: 'working' | 'done' = 'done',
  stateStartedAt = 100
): AgentStatusIpcPayload {
  return {
    agentType,
    state,
    prompt: '',
    paneKey,
    connectionId: null,
    receivedAt: stateStartedAt,
    stateStartedAt,
    ...(sessionId ? { providerSession: { key: 'session_id', id: sessionId } } : {})
  }
}

it('moves shared opencode and opencode2 panes with the same session ID and refuses legacy separate-profile panes', async () => {
  const sharedA = makePty('pty-oc-1')
  const sharedB = makePty('pty-oc2-1')
  const legacy = makePty('pty-oc-legacy')
  const rows = new Map<string, AgentStatusIpcPayload>([
    ['t1:l1', makeStatusRow('t1:l1', 'opencode', 'sess-oc-1')],
    ['t2:l2', makeStatusRow('t2:l2', 'opencode2', 'sess-oc-2')],
    ['t3:l3', makeStatusRow('t3:l3', 'opencode', 'sess-oc-legacy')]
  ])
  const paneKeys = new Map([
    ['pty-oc-1', 't1:l1'],
    ['pty-oc2-1', 't2:l2'],
    ['pty-oc-legacy', 't3:l3']
  ])
  noteManagedDataLaunchProfile('pty-oc-1', {
    provider: 'opencode',
    accountId: 'acct-a',
    shared: true
  })
  commitManagedDataPaneProfile('pty-oc-1', false)
  noteManagedDataLaunchProfile('pty-oc2-1', {
    provider: 'opencode',
    accountId: 'acct-a',
    shared: true
  })
  commitManagedDataPaneProfile('pty-oc2-1', false)
  noteManagedDataLaunchProfile('pty-oc-legacy', { provider: 'opencode', accountId: 'acct-a' })
  commitManagedDataPaneProfile('pty-oc-legacy', false)
  try {
    const adapter = createManagedDataAutomaticTerminalAdapter(
      'opencode',
      ['opencode', 'opencode2'],
      () => null,
      {
        getPtyRecordForPaneKey: (key) =>
          [sharedA, sharedB, legacy].find((p) => paneKeys.get(p.ptyId) === key),
        paneOfPty: (pty) => ({ paneKey: pty ? (paneKeys.get(pty.ptyId) ?? null) : null }),
        getAgentStatusRowsForPane: (key) => (rows.has(key) ? [rows.get(key)!] : []),
        snapshotAgyHostPtys: () => [sharedA, sharedB, legacy]
      },
      () => ({
        list: () => ({
          activeAccountId: 'acct-b',
          accounts: [
            {
              id: 'acct-a',
              label: 'A',
              integrations: ['openai'],
              credentialIds: ['c1'],
              createdAt: 1
            },
            {
              id: 'acct-b',
              label: 'B',
              integrations: ['openai'],
              credentialIds: ['c2'],
              createdAt: 2
            }
          ]
        }),
        onChanged: () => () => {}
      })
    )
    const panes = await adapter.panes()
    const restartedSessions: { agent: string; id: string | undefined }[] = []
    const deps: SinglePaneAccountMoveDeps = {
      phaseOf: () => 'done',
      restartRefusalBeforeStop: () => null,
      restartAgentPaneInPlace: async (ptyId, session, stillCurrent, beforeStop) => {
        expect(await stillCurrent()).toBe(true)
        expect(beforeStop(makePty(ptyId))).toBe(true)
        restartedSessions.push({ agent: session.agent, id: session.providerSession?.id })
        return { ok: true, ptyId: `${ptyId}-next` }
      }
    }
    const oc1 = panes.find((p) => p.pty.ptyId === 'pty-oc-1')!
    const oc2 = panes.find((p) => p.pty.ptyId === 'pty-oc2-1')!
    const ocLegacy = panes.find((p) => p.pty.ptyId === 'pty-oc-legacy')!

    expect(classifyPaneForAccountMove(oc1, adapter, 'acct-b', deps, false)).toEqual({
      kind: 'eligible'
    })
    expect(classifyPaneForAccountMove(oc2, adapter, 'acct-b', deps, false)).toEqual({
      kind: 'eligible'
    })
    expect(classifyPaneForAccountMove(ocLegacy, adapter, 'acct-b', deps, false)).toEqual({
      kind: 'blocked',
      reason: 'opencode_separate_profile'
    })
    expect(classifyPaneForAccountMove(oc1, adapter, null, deps, false)).toEqual({
      kind: 'blocked',
      reason: 'opencode_separate_profile'
    })
    expect(groupManualAccountSwitchBlocked(['opencode_separate_profile'])[0]?.message).toBe(
      'This conversation belongs to a separate OpenCode profile. Switch back to that profile to continue.'
    )

    const r1 = await moveSingleAgentPane(deps, {
      provider: 'opencode',
      terminal: adapter,
      pane: oc1,
      targetAccount: 'acct-b',
      continueAfterLimit: false,
      stillAllowed: () => true
    })
    const r2 = await moveSingleAgentPane(deps, {
      provider: 'opencode',
      terminal: adapter,
      pane: oc2,
      targetAccount: 'acct-b',
      continueAfterLimit: false,
      stillAllowed: () => true
    })
    expect(r1).toMatchObject({ status: 'moved', ptyId: 'pty-oc-1-next' })
    expect(r2).toMatchObject({ status: 'moved', ptyId: 'pty-oc2-1-next' })
    expect(restartedSessions).toEqual([
      { agent: 'opencode', id: 'sess-oc-1' },
      { agent: 'opencode2', id: 'sess-oc-2' }
    ])
  } finally {
    forgetManagedDataPaneProfile('pty-oc-1')
    forgetManagedDataPaneProfile('pty-oc2-1')
    forgetManagedDataPaneProfile('pty-oc-legacy')
  }
})

it('refuses Codex panes when Codex history sharing is off', async () => {
  const pty = makePty('pty-codex-1')
  const adapter = createCodexAutomaticTerminalAdapter({
    ptysById: new Map([[pty.ptyId, pty]]),
    ptyController: () => null,
    restartedClaudePanes: new Map(),
    getClaudeSelectionEpoch: () => 0,
    agyTerminalNotes: new Map(),
    agyPanePlans: async () => {},
    handleByPtyId: new Map(),
    claudeAgentTeams: { holdsHandle: () => false },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial test stub; only accessed fields are populated.
    accounts: {
      getClaudeAccountsSnapshot: () => ({
        activeAccountId: null,
        accounts: [],
        systemDefault: null
      })
    } as never,
    store: () => ({
      getSettings: () => ({
        codexShareHistoryAcrossAccounts: false,
        activeCodexManagedAccountId: 'codex-b'
      })
    }),
    isReattachedPty: () => false,
    paneOfPty: () => ({ paneKey: 't1:l1' }),
    listClaudePanes: () => [],
    snapshotAgyHostPtys: () => [pty],
    claudePaneOf: () => null,
    getAgentStatusRowsForPane: () => [makeStatusRow('t1:l1', 'codex', 'thread-1')],
    agyTerminalOf: () => null,
    agyInFront: async () => false,
    forgetAgyInvocation: () => {},
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial test stub; only accessed fields are populated.
    codexPaneAccount: () => ({ selectionKey: 'host', accountId: 'codex-a' }) as never
  })
  const [pane] = await adapter.panes()
  const verdict = classifyPaneForAccountMove(
    pane,
    adapter,
    'codex-b',
    { phaseOf: () => 'done', restartRefusalBeforeStop: () => null },
    false
  )
  expect(verdict).toEqual({ kind: 'blocked', reason: 'codex_history_isolated' })
})

it('defers terminal drafts, aborts if remote typing arrives during preflight, and isolates a stalled sibling', async () => {
  const paneA: AutomaticSwitchTerminalPane = {
    agent: 'claude',
    pty: makePty('pty-a'),
    paneKey: 't1:a',
    session: { key: 'session_id', id: 'sess-a' }
  }
  const paneB: AutomaticSwitchTerminalPane = {
    agent: 'claude',
    pty: makePty('pty-b'),
    paneKey: 't1:b',
    session: { key: 'session_id', id: 'sess-b' }
  }
  const panesByKey = new Map([
    ['t1:a', paneA],
    ['t1:b', paneB]
  ])
  let phaseA: AgentPhase = 'done'
  let typedAtA: number | null = 150
  let revA = 1
  const rowA = makeStatusRow('t1:a', 'claude', 'sess-a', 'done', 100)
  const rowB = makeStatusRow('t1:b', 'claude', 'sess-b', 'done', 100)
  const stallB = Promise.withResolvers<{ ok: true; ptyId: string }>()
  const restarted: string[] = []

  const terminal: AutomaticSwitchTerminalAdapter = {
    agents: ['claude'],
    resumes: true,
    hostAccount: () => 'acct-b',
    panes: async () => [paneA, paneB],
    paneForKey: (key) => panesByKey.get(key) ?? null,
    paneAccount: () => 'acct-a'
  }
  const deps: SinglePaneAccountMoveDeps = {
    phaseOf: (key) => (key === 't1:a' ? phaseA : 'done'),
    restartRefusalBeforeStop: () => null,
    readStatusRow: (key) => (key === 't1:a' ? rowA : key === 't1:b' ? rowB : null),
    readLastTypedInputAt: (ptyId) => (ptyId === 'pty-a' ? typedAtA : null),
    readTypedInputRevision: (ptyId) => (ptyId === 'pty-a' ? revA : 0),
    beforeIdleMove: async (key) => {
      if (key === 't1:a' && revA === 2) {
        // Simulate remote typing arriving during preflight.
        revA = 3
      }
    },
    restartAgentPaneInPlace: async (ptyId, _session, stillCurrent, beforeStop) => {
      if (ptyId === 'pty-b') {
        return stallB.promise
      }
      if (!(await stillCurrent()) || !beforeStop(paneA.pty)) {
        return { ok: false, reason: 'busy' }
      }
      restarted.push(ptyId)
      return { ok: true, ptyId: `${ptyId}-next` }
    }
  }

  expect(hasTerminalPaneUnsentDraft(rowA, 150)).toBe(true)
  expect(hasTerminalPaneUnsentDraft(rowA, 50)).toBe(false)
  // Draft typed during a working turn (t=150) before turn completion (t=200) stays protected.
  expect(
    hasTerminalPaneUnsentDraft({ state: 'done', stateStartedAt: 200, turnStartedAt: 100 }, 150)
  ).toBe(true)
  expect(
    hasTerminalPaneUnsentDraft({ state: 'done', stateStartedAt: 200, turnStartedAt: 100 }, 50)
  ).toBe(false)

  const tracker = new DeferredPaneAccountMoveTracker(deps, {
    isGenerationCurrent: () => true
  })
  tracker.defer({
    provider: 'claude',
    paneKey: 't1:a',
    ptyId: 'pty-a',
    incarnationId: 'inc-1',
    sessionId: 'sess-a',
    targetAccount: 'acct-b',
    generation: 'gen-1',
    continueAfterLimit: false,
    terminal
  })
  tracker.defer({
    provider: 'claude',
    paneKey: 't1:b',
    ptyId: 'pty-b',
    incarnationId: 'inc-1',
    sessionId: 'sess-b',
    targetAccount: 'acct-b',
    generation: 'gen-1',
    continueAfterLimit: false,
    terminal
  })

  // Unrelated 1,000 bindings are O(1) no-ops.
  for (let i = 0; i < 1_000; i += 1) {
    expect(await tracker.onPaneSafeEdge(`unrelated:${i}`)).toBeNull()
  }

  // Start stalled sibling B; A must still progress independently.
  const bPromise = tracker.onPaneSafeEdge('t1:b')

  // A still has a draft -> stays deferred.
  expect(await tracker.onPaneSafeEdge('t1:a')).toEqual({
    status: 'deferred',
    reason: 'terminal_draft'
  })
  expect(tracker.has('t1:a')).toBe(true)

  // Draft cleared, but remote typing arrives during beforeIdleMove preflight -> stays deferred.
  typedAtA = null
  revA = 2
  expect(await tracker.onPaneSafeEdge('t1:a')).toEqual({
    status: 'deferred',
    reason: 'terminal_draft'
  })
  expect(restarted).toEqual([])

  // Now clean safe edge -> moves even while sibling B is still stalled!
  phaseA = 'done'
  expect(await tracker.onPaneSafeEdge('t1:a')).toEqual({ status: 'moved', ptyId: 'pty-a-next' })
  expect(restarted).toEqual(['pty-a'])
  expect(tracker.has('t1:a')).toBe(false)

  // Unblock stalled sibling B.
  stallB.resolve({ ok: true, ptyId: 'pty-b-next' })
  expect(await bPromise).toEqual({ status: 'moved', ptyId: 'pty-b-next' })
  expect(tracker.size).toBe(0)
})

it('reports deferred for queued or delivering chats and released for idle off-account chats', async () => {
  const makeSession = (hasQueued: boolean) => ({
    child: { fence: 1, phase: 'ready' as const },
    journal: {
      reads: {
        input: vi.fn(async () => ({ submission: hasQueued ? { clientMessageId: 'm1' } : null }))
      }
    }
  })
  const sessions = new Map([
    ['s-queued', makeSession(true)],
    ['s-delivering', makeSession(false)],
    ['s-idle', makeSession(false)]
  ])
  const retire = vi.fn(async () => 'released' as const)
  const common = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial test stub; only accessed fields are populated.
    sessions: sessions as never,
    serialize: async <T>(_id: string, task: () => Promise<T>) => task(),
    delivering: (id: string) => id === 's-delivering',
    retire,
    committed: () => true
  }

  expect(await retireStructuredAgentSessionChildOnOtherAccount('s-queued', common)).toBe('deferred')
  expect(await retireStructuredAgentSessionChildOnOtherAccount('s-delivering', common)).toBe(
    'deferred'
  )
  expect(await retireStructuredAgentSessionChildOnOtherAccount('s-idle', common)).toBe('released')
  expect(retire).toHaveBeenCalledTimes(1)
  expect(retire).toHaveBeenCalledWith('s-idle', undefined, undefined, common.committed)
})
