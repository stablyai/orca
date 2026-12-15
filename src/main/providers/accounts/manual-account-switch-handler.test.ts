import { expect, it, vi } from 'vitest'
import {
  resolveAccountSwitchRunningSessions,
  retireLegacyAccountSwitchSettingsPatch
} from '../../../shared/settings/account-switch-running-sessions-migration'
import type { RuntimePtyWorktreeRecord } from '../../runtime/terminal/records/runtime-terminal-state-records'
import type {
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalPane
} from './automatic-switch-adapter'
import {
  ManualAccountSwitchHandler,
  type LiveManualSwitchChat
} from './manual-account-switch-handler'
import { KeptAccountChildGuard } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-outgrown-child'

function makePty(ptyId: string): RuntimePtyWorktreeRecord {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial test stub; only accessed fields are populated.
  return {
    ptyId,
    incarnationId: 'inc-1',
    worktreeId: 'wt-1',
    connectionId: null,
    isWsl: null,
    wslDistro: null,
    connected: true
  } as RuntimePtyWorktreeRecord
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

it('migrates raw legacy running-session settings deterministically and retires both old keys', () => {
  // Explicit new key always wins, including explicit ask.
  expect(
    resolveAccountSwitchRunningSessions({
      accountSwitchRunningSessions: 'ask',
      claudeAccountSwitchRunningSessions: 'restart',
      antigravityAccountSwitchRunningSessions: 'restart'
    })
  ).toBe('ask')
  expect(resolveAccountSwitchRunningSessions({ accountSwitchRunningSessions: 'move' })).toBe('move')
  expect(resolveAccountSwitchRunningSessions({ accountSwitchRunningSessions: 'keep' })).toBe('keep')

  // Single or agreed legacy choices carry over.
  expect(
    resolveAccountSwitchRunningSessions({ claudeAccountSwitchRunningSessions: 'restart' })
  ).toBe('move')
  expect(
    resolveAccountSwitchRunningSessions({ antigravityAccountSwitchRunningSessions: 'restart' })
  ).toBe('move')
  expect(
    resolveAccountSwitchRunningSessions({
      claudeAccountSwitchRunningSessions: 'restart',
      antigravityAccountSwitchRunningSessions: 'restart'
    })
  ).toBe('move')
  expect(resolveAccountSwitchRunningSessions({ claudeAccountSwitchRunningSessions: 'keep' })).toBe(
    'keep'
  )
  expect(
    resolveAccountSwitchRunningSessions({ antigravityAccountSwitchRunningSessions: 'keep' })
  ).toBe('keep')
  expect(
    resolveAccountSwitchRunningSessions({
      claudeAccountSwitchRunningSessions: 'keep',
      antigravityAccountSwitchRunningSessions: 'keep'
    })
  ).toBe('keep')

  // Conflicts, absence, old ask, #67580 choose, and invalid values become ask.
  expect(resolveAccountSwitchRunningSessions({})).toBe('ask')
  expect(
    resolveAccountSwitchRunningSessions({
      claudeAccountSwitchRunningSessions: 'restart',
      antigravityAccountSwitchRunningSessions: 'keep'
    })
  ).toBe('ask')
  expect(
    resolveAccountSwitchRunningSessions({
      claudeAccountSwitchRunningSessions: 'keep',
      antigravityAccountSwitchRunningSessions: 'restart'
    })
  ).toBe('ask')
  expect(resolveAccountSwitchRunningSessions({ claudeAccountSwitchRunningSessions: 'ask' })).toBe(
    'ask'
  )
  expect(
    resolveAccountSwitchRunningSessions({ claudeAccountSwitchRunningSessions: 'choose' })
  ).toBe('ask')
  expect(
    resolveAccountSwitchRunningSessions({
      claudeAccountSwitchRunningSessions: 'restart',
      antigravityAccountSwitchRunningSessions: 'invalid'
    })
  ).toBe('ask')

  expect(retireLegacyAccountSwitchSettingsPatch('move')).toEqual({
    accountSwitchRunningSessions: 'move',
    claudeAccountSwitchRunningSessions: undefined,
    antigravityAccountSwitchRunningSessions: undefined
  })
})

it('enforces initiator authority, once-only answer, save-failure fallback, A->B->A fencing, and disconnect', async () => {
  let hostAccount: string | null = 'acct-b'
  const keepGuard = new KeptAccountChildGuard()
  const pane = makePane('pty-1', 't1:l1', 'sess-1')
  const blockedPane = makePane('pty-2', 't2:l2', null, {
    cannotFollow: true,
    cannotFollowReason: 'unverified_conversation'
  })
  const restarted: string[] = []
  const released: string[] = []
  const terminal: AutomaticSwitchTerminalAdapter = {
    agents: ['claude'],
    resumes: true,
    hostAccount: () => hostAccount,
    panes: async () => [pane, blockedPane],
    paneForKey: (key) => (key === 't1:l1' ? pane : null),
    paneAccount: () => 'acct-a'
  }
  const handler = new ManualAccountSwitchHandler({
    readRawSettings: () => ({ accountSwitchRunningSessions: 'ask' }),
    savePreference: () => {
      throw new Error('disk full')
    },
    terminalAdapter: () => terminal,
    currentHostAccount: () => hostAccount,
    keepGuard,
    paneMoveDeps: {
      phaseOf: () => 'done',
      restartRefusalBeforeStop: () => null,
      restartAgentPaneInPlace: async (ptyId) => {
        restarted.push(ptyId)
        return { ok: true, ptyId: `${ptyId}-next` }
      }
    },
    listLiveOffAccountChats: async () => [
      { sessionId: 'chat-1', fence: 7, isWorker: true, isAlreadyLimited: false }
    ],
    releaseChatOffAccount: async (id) => {
      released.push(id)
      return 'released'
    },
    isChatFenceLive: (id, fence) => id === 'chat-1' && fence === 7
  })

  const ask = await handler.handleCommittedSelection({
    provider: 'claude',
    previousAccountId: 'acct-a',
    targetAccountId: 'acct-b',
    targetLabel: 'b@example.test',
    mode: 'interactive',
    initiatorId: 'client-1'
  })
  expect(ask.decision).toBe('ask')
  expect(ask.counts).toEqual({
    chats: 1,
    terminals: 1,
    workers: 1,
    limitStopped: 0,
    busy: 0
  })
  expect(ask.blocked).toHaveLength(1)
  expect(ask.blocked[0]?.reason).toBe('unverified_conversation')
  expect(keepGuard.isKept('chat-1', 7)).toBe(true)
  expect(keepGuard.isKept('chat-1', 8)).toBe(false)

  // Wrong initiator is rejected without consuming the ask.
  expect(
    await handler.answerRunningSessions({ askId: ask.askId!, action: 'move' }, 'client-2')
  ).toMatchObject({ accepted: false, stale: true })

  // Original initiator succeeds even if saving the remembered preference throws.
  const ans = await handler.answerRunningSessions(
    { askId: ask.askId!, action: 'move', remember: true },
    'client-1'
  )
  expect(ans).toMatchObject({
    accepted: true,
    preferenceSaved: false,
    moved: { chats: 1, terminals: 1, workers: 1 }
  })
  expect(released).toEqual(['chat-1'])
  expect(restarted).toEqual(['pty-1'])
  expect(keepGuard.isKept('chat-1', 7)).toBe(false)

  // Consumed ask cannot be answered a second time.
  expect(
    await handler.answerRunningSessions({ askId: ask.askId!, action: 'move' }, 'client-1')
  ).toMatchObject({ accepted: false, stale: true })

  // A -> B -> A supersedes the earlier ask even if host returns to acct-a.
  hostAccount = 'acct-a'
  const ask2 = await handler.handleCommittedSelection({
    provider: 'claude',
    previousAccountId: 'acct-b',
    targetAccountId: 'acct-a',
    targetLabel: 'a@example.test',
    mode: 'interactive',
    initiatorId: 'client-1'
  })
  handler.onClientDisconnected('client-1')
  expect(
    await handler.answerRunningSessions({ askId: ask2.askId!, action: 'move' }, 'client-1')
  ).toMatchObject({ accepted: false, stale: true })
})

it('applies Ask, Move, Keep, and CLI uniformly to both running and limit-stopped sessions', async () => {
  let pref: 'ask' | 'move' | 'keep' = 'keep'
  const recoveredChats: string[] = []
  const restartedPanes: { ptyId: string; followupPrompt?: string }[] = []
  const limitedChat: LiveManualSwitchChat = {
    sessionId: 'chat-lim',
    fence: 2,
    isWorker: false,
    isAlreadyLimited: true
  }
  const normalChat: LiveManualSwitchChat = {
    sessionId: 'chat-live',
    fence: 3,
    isWorker: false,
    isAlreadyLimited: false,
    isBusy: true
  }
  const limitedPane = makePane('pty-lim', 't1:lim', 'sess-lim')
  const terminal: AutomaticSwitchTerminalAdapter = {
    agents: ['claude'],
    resumes: true,
    hostAccount: () => 'acct-b',
    panes: async () => [limitedPane],
    paneForKey: (k) => (k === 't1:lim' ? limitedPane : null),
    paneAccount: () => 'acct-a'
  }
  const keepGuard = new KeptAccountChildGuard()
  const handler = new ManualAccountSwitchHandler({
    readRawSettings: () => ({ accountSwitchRunningSessions: pref }),
    savePreference: vi.fn(),
    terminalAdapter: () => terminal,
    currentHostAccount: () => 'acct-b',
    keepGuard,
    paneMoveDeps: {
      continuesAfterUsageLimit: () => true,
      phaseOf: () => 'done',
      restartRefusalBeforeStop: () => null,
      restartAgentPaneInPlace: async (ptyId, session) => {
        restartedPanes.push({ ptyId, followupPrompt: session.followupPrompt })
        return { ok: true, ptyId: `${ptyId}-next` }
      }
    },
    isLimitedPane: (k) => k === 't1:lim',
    listLiveOffAccountChats: async () => [limitedChat, normalChat],
    releaseChatOffAccount: async () => 'released',
    isChatFenceLive: () => true,
    recoverAlreadyLimitedChat: async (id) => {
      recoveredChats.push(id)
      return true
    }
  })

  // Keep and CLI leave limit-stopped sessions in place alongside running ones.
  const keepResult = await handler.handleCommittedSelection({
    provider: 'claude',
    previousAccountId: 'acct-a',
    targetAccountId: 'acct-b',
    targetLabel: 'b@example.test',
    mode: 'interactive',
    initiatorId: 'ui-1'
  })
  expect(keepResult).toMatchObject({
    decision: 'keep',
    counts: { chats: 2, terminals: 1, workers: 0, limitStopped: 2, busy: 1 },
    limitedMoved: 0,
    keptCount: 3
  })
  expect(keepGuard.isKept('chat-lim', 2)).toBe(true)
  expect(recoveredChats).toEqual([])
  expect(restartedPanes).toEqual([])

  pref = 'move'
  const cliResult = await handler.handleCommittedSelection({
    provider: 'claude',
    previousAccountId: 'acct-a',
    targetAccountId: 'acct-b',
    targetLabel: 'b@example.test',
    mode: 'cli',
    initiatorId: 'cli-1'
  })
  expect(cliResult).toMatchObject({ decision: 'keep', limitedMoved: 0, keptCount: 3 })
  expect(recoveredChats).toEqual([])
  expect(restartedPanes).toEqual([])

  // Ask includes limit-stopped sessions in the counts and moves + continues them only if answered Move.
  pref = 'ask'
  const askResult = await handler.handleCommittedSelection({
    provider: 'claude',
    previousAccountId: 'acct-a',
    targetAccountId: 'acct-b',
    targetLabel: 'b@example.test',
    mode: 'interactive',
    initiatorId: 'ui-1'
  })
  expect(askResult).toMatchObject({
    decision: 'ask',
    counts: { chats: 2, terminals: 1, workers: 0, limitStopped: 2, busy: 1 },
    limitedMoved: 0,
    keptCount: 3
  })
  expect(recoveredChats).toEqual([])
  expect(restartedPanes).toEqual([])

  const movedAns = await handler.answerRunningSessions(
    { askId: askResult.askId!, action: 'move' },
    'ui-1'
  )
  expect(movedAns).toMatchObject({ accepted: true, moved: { chats: 2, terminals: 1, workers: 0 } })
  expect(recoveredChats).toEqual(['chat-lim'])
  expect(restartedPanes).toHaveLength(1)
  expect(restartedPanes[0]?.followupPrompt).toBeTruthy()

  // Move moves and continues limit-stopped sessions immediately.
  recoveredChats.length = 0
  restartedPanes.length = 0
  pref = 'move'
  const moveResult = await handler.handleCommittedSelection({
    provider: 'claude',
    previousAccountId: 'acct-a',
    targetAccountId: 'acct-b',
    targetLabel: 'b@example.test',
    mode: 'interactive',
    initiatorId: 'ui-1'
  })
  expect(moveResult).toMatchObject({ decision: 'move', limitedMoved: 2, keptCount: 0 })
  expect(recoveredChats).toEqual(['chat-lim'])
  expect(restartedPanes[0]?.followupPrompt).toBeTruthy()

  // Devin is explicitly excluded.
  const devinResult = await handler.handleCommittedSelection({
    provider: 'devin',
    previousAccountId: 'd1',
    targetAccountId: 'd2',
    targetLabel: 'd2@example.test',
    mode: 'interactive',
    initiatorId: 'client-1'
  })
  expect(devinResult.decision).toBe('none')
  expect(devinResult.keptCount).toBe(0)
})

it('reports and defers draft-bearing terminals under both Ask->Move and Move, moving them once cleared', async () => {
  let pref: 'ask' | 'move' = 'ask'
  let drafted = true
  const draftPane = makePane('pty-draft', 't1:draft', 'sess-draft')
  const idlePane = makePane('pty-idle', 't1:idle', 'sess-idle')
  const restarted: string[] = []
  const terminal: AutomaticSwitchTerminalAdapter = {
    agents: ['claude'],
    resumes: true,
    hostAccount: () => 'acct-b',
    panes: async () => [draftPane, idlePane],
    paneForKey: (k) => (k === 't1:draft' ? draftPane : k === 't1:idle' ? idlePane : null),
    paneAccount: () => 'acct-a'
  }
  const handler = new ManualAccountSwitchHandler({
    readRawSettings: () => ({ accountSwitchRunningSessions: pref }),
    savePreference: vi.fn(),
    terminalAdapter: () => terminal,
    currentHostAccount: () => 'acct-b',
    keepGuard: new KeptAccountChildGuard(),
    paneMoveDeps: {
      phaseOf: () => 'done',
      restartRefusalBeforeStop: () => null,
      readStatusRow: () => ({
        paneKey: 't1:draft',
        agentType: 'claude',
        state: 'done',
        stateStartedAt: 100,
        receivedAt: 100,
        prompt: '',
        connectionId: null
      }),
      readLastTypedInputAt: (ptyId) => (ptyId === 'pty-draft' && drafted ? 200 : null),
      restartAgentPaneInPlace: async (ptyId) => {
        restarted.push(ptyId)
        return { ok: true, ptyId: `${ptyId}-next` }
      }
    },
    listLiveOffAccountChats: async () => [],
    releaseChatOffAccount: async () => 'released',
    isChatFenceLive: () => true
  })

  const expectedDraftBlocked = [
    {
      reason: 'terminal_draft',
      count: 1,
      message: 'Finish or clear your draft to move this terminal.'
    }
  ]

  const ask = await handler.handleCommittedSelection({
    provider: 'claude',
    previousAccountId: 'acct-a',
    targetAccountId: 'acct-b',
    targetLabel: 'b@example.test',
    mode: 'interactive',
    initiatorId: 'ui-1'
  })
  expect(ask.decision).toBe('ask')
  expect(ask.counts).toMatchObject({ chats: 0, terminals: 1 })
  expect(ask.blocked).toEqual(expectedDraftBlocked)

  const answer = await handler.answerRunningSessions(
    { askId: ask.askId!, action: 'move', remember: false },
    'ui-1'
  )
  expect(answer).toMatchObject({
    accepted: true,
    moved: { chats: 0, terminals: 1, workers: 0 },
    deferred: { chats: 0, terminals: 1, workers: 0 },
    blocked: expectedDraftBlocked
  })
  expect(restarted).toEqual(['pty-idle'])

  drafted = false
  await handler.onPaneSafeEdge('t1:draft')
  expect(restarted).toEqual(['pty-idle', 'pty-draft'])

  restarted.length = 0
  drafted = true
  pref = 'move'
  const move = await handler.handleCommittedSelection({
    provider: 'claude',
    previousAccountId: 'acct-a',
    targetAccountId: 'acct-b',
    targetLabel: 'b@example.test',
    mode: 'interactive',
    initiatorId: 'ui-1'
  })
  expect(move.decision).toBe('move')
  expect(move.blocked).toEqual(expectedDraftBlocked)
  expect(restarted).toEqual(['pty-idle'])

  drafted = false
  await handler.onPaneSafeEdge('t1:draft')
  expect(restarted).toEqual(['pty-idle', 'pty-draft'])
})
