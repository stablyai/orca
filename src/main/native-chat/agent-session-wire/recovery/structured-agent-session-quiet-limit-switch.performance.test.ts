// Perf contracts for the quiet automatic account switch, reverted in #61658 for STA-25184 (a full
// sweep pass ran for every held cut) and re-landed without it.
import { expect, it } from 'vitest'
import { StructuredAgentSessionUsageLimitContinue } from './structured-agent-session-usage-limit-continue'
import { switchTakesCut } from './structured-agent-session-usage-limit-switch-hold'
import type { UsageLimitSweepDeps } from './structured-agent-session-host-background'
import type { HostUsageLimitCut } from './structured-agent-session-usage-limit-chain'
import { botRequestsTurnAnswered } from '../../../bots/bot-turn-answered-requests'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { JournalSqlReads } from '../../agent-session-journal/journal-sql-reads'

const NOW = 1_800_000_000_000

it('holds 30 failed ends with no sweep pass, deciding each once with no I/O', () => {
  const reads = { visible: 0, records: 0, floors: 0, cuts: 0, sleep: 0 }
  const record = (id: string) => ({
    sessionId: id,
    provider: 'claude',
    location: { executionHostId: 'host-1', workspaceId: 'ws', wslDistro: null }
  })
  const store = {
    hostId: 'host-1',
    getRecord: (id: string) => (reads.records++, record(id)),
    listVisibleSessionIds: () => (reads.visible++, []),
    listBackgroundSessionIds: () => (reads.visible++, []),
    isSessionTabVisible: () => true,
    isSessionInBackground: () => false,
    cancelUsageLimitContinue: async () => {},
    clearUsageLimitContinueCancel: async () => {}
  }
  const usageLimitAutoContinue = {
    isEnabled: () => true,
    isAccountSwitchingEnabled: () => true,
    isWorkspaceAsleep: () => (reads.sleep++, false),
    subscribe: () => () => {},
    automaticSwitchAdapters: new Map([['claude', { after: () => (reads.floors++, 0) }]])
  }
  const host = {
    store,
    usageLimitAutoContinue,
    logger: { warn: () => {}, info: () => {}, error: () => {}, debug: () => {} }
  }
  const sweep = new StructuredAgentSessionUsageLimitContinue({
    host,
    sessions: new Map(),
    readLoadedCut: async () => (reads.cuts++, null),
    readSavedCut: async () => (reads.cuts++, null),
    serialize: (_id, run) => run(),
    send: async () => ({ ok: true }),
    publish: () => {},
    now: () => NOW,
    switchCandidate: (id: string, cut: HostUsageLimitCut) =>
      switchTakesCut(host as unknown as Parameters<typeof switchTakesCut>[0], id, cut)
  } as unknown as UsageLimitSweepDeps)
  const cutOf = (id: string): HostUsageLimitCut => ({
    turnItemId: `orca:${id}`,
    chain: 0,
    fence: 1,
    resetsAt: NOW + 3_600_000,
    turnEndedAt: NOW
  })
  const ids = Array.from({ length: 30 }, (_, i) => `chat-${i}`)
  // Status publish, completion feed and failure source each ask for every end.
  for (let ask = 0; ask < 3; ask++) {
    for (const id of ids) {
      expect(sweep.switchHolds.holdsEnd(id, cutOf(id))).toBe(true)
    }
  }
  const decided = { ...reads }
  for (const id of ids) {
    sweep.switchHolds.holdsEnd(id, cutOf(id))
  }
  expect(reads).toEqual(decided)
  // No pass ran: a pass lists the open chats first, and nothing read a cut.
  expect(reads.visible).toBe(0)
  expect(reads.cuts).toBe(0)
  // Nor a scan of sleeping workspaces per new hold: the pass re-checks sleep.
  expect(reads.sleep).toBe(0)
  sweep.dispose()
})

it("answers a continuation's end from the turn it continues, with no window scan", async () => {
  const calls = { attribution: 0, continued: 0, window: 0 }
  const message = (itemId: string, body: AgentJournalRenderItem['body']) =>
    ({ itemId, body }) as AgentJournalRenderItem
  const handoff = message('orca:handoff', {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'please look' }],
    from: { orchestration: { message: 'mail-notice', messages: [{ messageId: 'req-1' }] } }
  } as unknown as AgentJournalRenderItem['body'])
  const resume = message('orca:continue', {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE }]
  })
  const steered = message('orca:steer', {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'and this' }],
    from: { orchestration: { message: 'mail-notice', messages: [{ messageId: 'req-2' }] } }
  } as unknown as AgentJournalRenderItem['body'])
  const reads = {
    // A completion names the provider's turn id; attribution resolves its journal item.
    turnAttribution: async (turnId: string) => {
      calls.attribution++
      return turnId === 'provider-turn-2'
        ? { turnItemId: 'orca:continued', opener: resume, messages: [resume, steered] }
        : { turnItemId: 'orca:limited', opener: handoff, messages: [handoff] }
    },
    usageLimitContinuedTurn: async (turnItemId: string) => {
      calls.continued++
      return turnItemId === 'orca:continued' ? 'orca:limited' : null
    },
    operationWindow: async () => {
      calls.window++
      throw new Error('a continuation never scans the send window')
    }
  } as unknown as Pick<
    JournalSqlReads,
    'turnAttribution' | 'operationWindow' | 'usageLimitContinuedTurn'
  >
  const isRequest = (id: string) => id.startsWith('req-')
  const requests = await botRequestsTurnAnswered(reads, 'provider-turn-2', isRequest, {
    reportFallback: true
  })
  // A request steered into the continuation never hides the ones the cut turn carried.
  expect(requests).toEqual(['req-2', 'req-1'])
  expect(calls).toEqual({ attribution: 2, continued: 1, window: 0 })
})
