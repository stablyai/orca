import { expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionSendBodyFingerprint } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { readTestJournalItems } from '../../../native-chat/agent-session-journal/chat-reads/journal-observation.test-support'
import { CodexAppServerFrameSizeError } from '../../app-server/codex-app-server-frame-size-error'
import { createCodexJournalTranslator } from '../journal/codex-structured-journal-translation'
import { healLegacyKeptCodexMcpElicitations, reopenKeptCodexState } from './codex-kept-reopen'
import { openKeptCodexState } from './codex-kept-snapshot'
import {
  chat,
  SESSION,
  STARTED_AT,
  THREAD,
  turn
} from './codex-thread-catch-up-contract-test-fixture'

type Chat = Awaited<ReturnType<typeof chat>>

it('extends a saved terminal continuation across a Codex resume', async () => {
  const c = await chat({ now: 1_700_000_000_000 })
  await c.open([turn(0)])
  await c.open([turn(0), turn(1)])
  expect((await c.texts()).filter((text) => text === '(continued-outside)')).toHaveLength(1)

  await c.reopen()
  await c.open([turn(0), turn(1), turn(2)])

  expect(await c.texts()).toEqual([
    'user:ask 0',
    'assistant:answer 0',
    '(continued-outside)',
    'user:ask 1',
    'assistant:answer 1',
    'user:ask 2',
    'assistant:answer 2'
  ])
})

it('commits a split history page in order only if both halves still match discovery', async () => {
  const c = await chat({ now: 1_700_000_000_000 })
  let changed = true
  const connection = {
    request: async (method: string, params?: Record<string, unknown>) => {
      const full = params?.itemsView === 'full'
      if (params?.limit !== 1) {
        if (full) {
          throw new CodexAppServerFrameSizeError(method, 200, 150)
        }
        return { data: [turn(1, 'summary'), turn(0, 'summary')], nextCursor: null }
      }
      if (params.cursor === 'older') {
        return { data: [turn(0)], nextCursor: null }
      }
      const newer = full ? turn(changed ? 2 : 1) : turn(1, 'summary')
      return { data: [newer], nextCursor: 'older' }
    }
  }
  await c.open([], { connection })
  expect(await c.texts()).toEqual([])

  changed = false
  await c.open([], { connection })
  await c.reopen()
  expect(await c.texts()).toEqual([
    'user:ask 0',
    'assistant:answer 0',
    'user:ask 1',
    'assistant:answer 1'
  ])
})

/** Streams `turn-0` live until its reply holds `partial`, then stops listening. */
async function streamRunningTurn(c: Chat, clock: { now: number }, partial: string) {
  const body: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'ask 0' }]
  }
  const clientMessageId = 'send-0'
  await c.journal.appendSubmission({
    clientMessageId,
    body,
    payloadFingerprint: agentSessionSendBodyFingerprint(SESSION, body),
    fence: 1,
    handoverRecorded: true
  })
  const translator = createCodexJournalTranslator({
    sink: c.deferred.sink,
    sessionId: SESSION,
    primaryThreadId: () => THREAD,
    now: () => clock.now
  })
  const send = (method: string, params: Record<string, unknown>) =>
    translator.handle({
      type: 'notification',
      sessionId: SESSION,
      threadId: THREAD,
      method,
      params: { threadId: THREAD, ...params }
    })
  const turnId = 'turn-0'
  send('turn/started', { turn: { id: turnId, status: 'inProgress', startedAt: STARTED_AT } })
  const prompt = { type: 'userMessage', id: 'u-0', clientId: clientMessageId, content: body.blocks }
  send('item/started', { turnId, item: prompt })
  send('item/completed', { turnId, item: prompt })
  await c.journal.resolveDispatch({
    clientMessageId,
    fence: 1,
    state: 'accepted',
    providerIdentity: { provider: 'codex', threadId: THREAD, turnId, ordinal: 0 }
  })
  const reply = { type: 'agentMessage', id: 'a-0', text: '' }
  send('item/started', { turnId, item: reply })
  send('item/agentMessage/delta', { turnId, itemId: reply.id, delta: partial })
  translator.flush()
  await c.deferred.drained()
  translator.dispose()
  return { prompt, reply }
}

it('settles a streamed running reply only from a terminal Codex history turn', async () => {
  const clock = { now: STARTED_AT * 1000 + 125 }
  const c = await chat(clock)
  const { prompt, reply } = await streamRunningTurn(c, clock, 'answer so')
  clock.now += 60_000

  // An in-progress snapshot may lag the streamed text, so it must not shorten it.
  const running = { ...turn(0), status: 'inProgress', completedAt: undefined }
  await c.open([{ ...running, items: [prompt, { ...reply, text: 'answer' }] }], {
    liveTurns: true
  })
  expect(await c.texts()).toEqual(['user:ask 0', 'assistant:answer so'])

  // Codex 0.154 reports completion on the turn without a timestamp on the message.
  const completed = { ...turn(0), items: [prompt, { ...reply, text: 'answer 0' }] }
  await c.open([completed], { liveTurns: true })
  await c.reopen()
  await c.open([completed], { liveTurns: true })
  expect(await c.texts()).toEqual(['user:ask 0', 'assistant:answer 0'])
})

/** Reopens the kept agent on a shared server that reads `turns`; returns its translator. */
async function reopenKept(c: Chat, turns: unknown[]) {
  const translator = createCodexJournalTranslator({
    sink: c.deferred.sink,
    sessionId: SESSION,
    primaryThreadId: () => THREAD
  })
  await openKeptCodexState({
    connection: {
      request: async () => ({ data: turns, nextCursor: null }),
      relay: {
        reattached: false,
        rebuilt: true,
        ownServer: false,
        releaseOutput: () => {},
        endedWork: () => undefined,
        openWork: () => undefined
      }
    },
    translator,
    chatKey: SESSION,
    threadId: THREAD,
    journal: c.journal,
    timeoutMs: 5_000,
    onError: (_threadId, error) => {
      throw error
    }
  })
  const complete = (turnId: string, item: unknown) =>
    translator.handle({
      type: 'notification',
      sessionId: SESSION,
      threadId: THREAD,
      method: 'item/completed',
      params: { threadId: THREAD, turnId, item }
    })
  return { translator, complete }
}

async function toolRows(c: Chat) {
  return (await readTestJournalItems(c.journal)).flatMap(({ body }) =>
    body.kind === 'tool-call' ? [[JSON.stringify(body.input), body.state]] : []
  )
}

it('updates backfilled history tool rows in place when they finish between catch-up and shared-server reopen', async () => {
  const clock = { now: 1_700_000_000_000 }
  const c = await chat(clock)
  const runningCmd = {
    type: 'commandExecution',
    id: 'cmd-race',
    command: 'echo hi',
    cwd: '/w',
    status: 'inProgress'
  }
  const completedCmd = {
    ...runningCmd,
    status: 'completed',
    aggregatedOutput: 'hi\n',
    exitCode: 0
  }
  const runningMcp = {
    type: 'mcpToolCall',
    id: 'mcp-race',
    server: 'github',
    tool: 'get_issue',
    arguments: { number: 56028 },
    status: 'inProgress'
  }
  const completedMcp = {
    ...runningMcp,
    status: 'completed',
    result: { content: [{ type: 'text', text: 'ok' }] }
  }

  const runningTurn = {
    id: 'turn-live',
    status: 'inProgress',
    itemsView: 'full',
    startedAt: 1_700_000_000,
    items: [runningCmd, runningMcp]
  }
  await c.open([runningTurn], { liveTurns: true })

  const completedTurn = {
    ...runningTurn,
    items: [completedCmd, completedMcp]
  }
  const { translator, complete } = await reopenKept(c, [completedTurn])
  complete('turn-live', completedCmd)
  complete('turn-live', completedMcp)
  translator.flush()
  await c.deferred.drained()

  expect(await toolRows(c)).toEqual([
    ['{"command":"echo hi","cwd":"/w"}', 'completed'],
    ['{"number":56028}', 'completed']
  ])
})

it('keeps a backfilled row to its own turn when Codex reuses a tool item id', async () => {
  const c = await chat({ now: 1_700_000_000_000 })
  const call = (query: string, status: string) => ({
    type: 'mcpToolCall',
    id: 'call_0',
    server: 's',
    tool: 't',
    arguments: { query },
    status,
    ...(status === 'completed'
      ? { result: { content: [{ type: 'text', text: `out ${query}` }] } }
      : {})
  })
  const turnOf = (n: number, query: string) => ({
    id: `turn-${n}`,
    status: 'inProgress',
    itemsView: 'full',
    startedAt: 1_700_000_000 + n * 100,
    items: [call(query, 'inProgress')]
  })
  const turns = [turnOf(1, 'first'), turnOf(2, 'second')]
  await c.open(turns, { liveTurns: true })
  const { translator, complete } = await reopenKept(c, turns.toReversed())

  complete('turn-1', call('first', 'completed'))
  complete('turn-3', call('third', 'completed'))
  translator.flush()
  await c.deferred.drained()

  expect(await toolRows(c)).toEqual([
    ['{"query":"first"}', 'completed'],
    ['{"query":"second"}', 'running'],
    ['{"query":"third"}', 'completed']
  ])
})

it('still reopens a kept chat and logs when legacy MCP elicitation heal reading fails', async () => {
  const c = await chat({ now: 1_700_000_000_000 })
  const translator = createCodexJournalTranslator({
    sink: c.deferred.sink,
    sessionId: SESSION,
    primaryThreadId: () => THREAD
  })
  const readError = new Error('sqlite busy during heal')
  const errors: { threadId: string; error: unknown }[] = []
  const snapshot = await reopenKeptCodexState({
    connection: {
      request: async () => ({
        data: [
          {
            id: 'turn-live',
            status: 'inProgress',
            itemsView: 'full',
            startedAt: 1_700_000_000,
            items: []
          }
        ],
        nextCursor: null
      }),
      relay: {
        relayId: 'r-heal-read-err',
        reattached: true,
        ownServer: true,
        releaseOutput: () => {},
        endedWork: () => undefined,
        openWork: () => undefined
      }
    },
    translator,
    sessionId: SESSION,
    threadId: THREAD,
    journal: {
      reads: {
        itemBody: c.journal.reads.itemBody,
        visitItems: async (filter, visit) => {
          if (filter.kinds.includes('approval')) {
            throw readError
          }
          await c.journal.reads.visitItems(filter, visit)
        }
      }
    },
    timeoutMs: 5_000,
    onError: (threadId, error) => {
      errors.push({ threadId, error })
    }
  })

  expect(snapshot.turns.map((turn) => turn.turnId)).toEqual(['turn-live'])
  expect(errors).toEqual([{ threadId: THREAD, error: readError }])
})

it('logs and reports 0 healed when tombstone admission is rejected', async () => {
  const errors: unknown[] = []
  const count = await healLegacyKeptCodexMcpElicitations({
    relayId: 'r-heal-reject',
    journal: {
      reads: {
        visitItems: async (_filter, visit) => {
          const itemId = `orca:${encodeURIComponent(`codex-prompt:${THREAD}:mcp-elicitation:11111111-1111-4111-8111-111111111111:101`)}`
          const body = {
            kind: 'approval' as const,
            title: 'Allow Gmail to send an email?',
            detail: null,
            options: [{ id: 'accept', label: 'Allow', intent: 'allow_once' as const }],
            resolution: {
              state: 'pending' as const,
              selectedOptionId: null,
              resolvedBy: null,
              resolvedAt: null
            }
          }
          visit(
            itemId,
            1,
            body,
            {},
            { itemId, revision: 1, body, sequence: 1, observedAt: 1_700_000_000_000 }
          )
        }
      }
    },
    translator: {
      tombstonePrompts: () => ({ accepted: false, reason: 'closed' })
    },
    onError: (error) => errors.push(error)
  })

  expect(count).toBe(0)
  expect(errors).toHaveLength(1)
  expect(String(errors[0])).toContain('closed')
})
