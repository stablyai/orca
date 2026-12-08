import { expect, it } from 'vitest'
import { readTestJournalItems } from '../../../native-chat/agent-session-journal/journal-observation.test-support'
import { createCodexJournalTranslator } from '../journal/codex-structured-journal-translation'
import { openKeptCodexState } from './codex-kept-snapshot'
import { chat, SESSION, THREAD } from './codex-thread-catch-up-contract-test-fixture'

type Chat = Awaited<ReturnType<typeof chat>>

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
