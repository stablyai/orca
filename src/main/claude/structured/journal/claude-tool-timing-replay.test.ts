import { afterEach, expect, it } from 'vitest'
import { openStopJournal } from '../../../native-chat/agent-session-journal/journal-stop-writer.test-fixture'
import { keptClaudeToolCalls } from '../../relay/claude-kept-turn'
import { claudeRelayAckFloor } from '../../relay/claude-relay-ack-floor'
import { createClaudeJournalTranslator } from './claude-structured-journal-translation'
import { claudeToolBody, claudeToolIdentity } from './claude-structured-item-translation'
import { claudeProvisionalCorrectionWriter } from '../../subagents/claude-provisional-row-corrections'
import { writeMcpAppRow } from '../../../native-chat/mcp-apps/mcp-app-row-write'
import { writeClaudeUnseenToolResult } from './claude-unseen-tool-result'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'

let journal: ReturnType<typeof openStopJournal> | undefined
const translators: ReturnType<typeof createClaudeJournalTranslator>[] = []
afterEach(() => {
  for (const translator of translators.splice(0)) {
    translator.dispose()
  }
  journal?.close()
  journal = undefined
})

it('keeps a saved start across reattach without timing the replay as a live result', () => {
  const saved = openStopJournal()
  journal = saved
  const before = createClaudeJournalTranslator({ sink: saved.sink, observeToolTimings: true })
  const after = createClaudeJournalTranslator({ sink: saved.sink, observeToolTimings: true })
  translators.push(before, after)
  const send = (translator: typeof before, id: string, at: number, end = false, newSend = false) =>
    translator.handle({
      type: 'message',
      sessionId: 'chat-1',
      observedAt: at,
      ...(newSend ? { startedSend: { clientMessageId: 'new-send', requestedAt: at } } : {}),
      message: {
        type: end ? 'user' : 'assistant',
        session_id: 'provider-1',
        parent_tool_use_id: null,
        uuid: `${id}-${end ? 'end' : 'start'}`,
        message: {
          role: end ? 'user' : 'assistant',
          content: [
            end
              ? { type: 'tool_result', tool_use_id: id, content: 'done' }
              : { type: 'tool_use', id, name: 'check', input: {} }
          ]
        }
      }
    })
  const timing = (id: string) =>
    saved
      .items()
      .flatMap(({ body }) =>
        body.kind === 'tool-call' && body.callId === id ? [body.observedTiming ?? null] : []
      )
  send(before, 'startup-replay', 800)
  send(before, 'startup-replay', 900, true)
  expect(timing('startup-replay')).toEqual([null])
  send(before, 'kept-call', 1_000, false, true)
  expect(timing('kept-call')).toEqual([{ startedAt: 1_000 }])
  after.adoptKept({
    turn: null,
    tools: keptClaudeToolCalls(saved.items()),
    backgroundTasks: [],
    subagentLaunches: new Map()
  })
  // The replay now arrives minutes later. Its fresh receipt time is not the original result's.
  send(after, 'kept-call', 100_000)
  send(after, 'kept-call', 100_001, true)
  expect(timing('kept-call')).toEqual([{ startedAt: 1_000 }])
  send(after, 'replayed-call', 100_002)
  send(after, 'replayed-call', 100_003, true)
  expect(timing('replayed-call')).toEqual([null])
  send(after, 'new-call', 200_000, false, true)
  send(after, 'new-call', 200_250, true)
  expect(timing('new-call')).toEqual([{ startedAt: 200_000, completedAt: 200_250 }])
})

it.each([false, true])(
  'retains a completed tool measurement when an earlier open tool forces replay (deferred=%s)',
  (deferred) => {
    const saved = openStopJournal({ deferred })
    journal = saved
    const before = createClaudeJournalTranslator({ sink: saved.sink, observeToolTimings: true })
    const after = createClaudeJournalTranslator({ sink: saved.sink, observeToolTimings: true })
    translators.push(before, after)
    const floor = claudeRelayAckFloor()
    const frames = [
      { id: 'holding-tool', at: 900, end: false },
      { id: 'completed-tool', at: 1_000, end: false },
      { id: 'completed-tool', at: 1_250, end: true }
    ].map(({ id, at, end }, index) => ({
      seq: index + 1,
      at,
      message: {
        type: end ? 'user' : 'assistant',
        session_id: 'provider-1',
        parent_tool_use_id: null,
        uuid: `${id}-${end ? 'end' : 'start'}`,
        message: {
          role: end ? 'user' : 'assistant',
          content: [
            end
              ? { type: 'tool_result', tool_use_id: id, content: 'done' }
              : { type: 'tool_use', id, name: 'check', input: {} }
          ]
        }
      }
    }))
    for (const { seq, at, message } of frames) {
      floor.observe(seq, JSON.stringify(message))
      before.handle({
        type: 'message',
        sessionId: 'chat-1',
        observedAt: at,
        ...(seq === 1 ? { startedSend: { clientMessageId: 'live-send', requestedAt: at } } : {}),
        message
      })
    }
    saved.drain()
    const measurement = () =>
      saved
        .items()
        .flatMap(({ body }) =>
          body.kind === 'tool-call' && body.callId === 'completed-tool'
            ? [body.observedTiming ?? null]
            : []
        )
    expect(measurement()).toEqual([{ startedAt: 1_000, completedAt: 1_250 }])
    const held = keptClaudeToolCalls(saved.items())
    expect(held.map((tool) => tool.id)).toEqual(['holding-tool'])
    after.adoptKept({ turn: null, tools: held, backgroundTasks: [], subagentLaunches: new Map() })
    expect(floor.floor(3)).toBe(1)
    for (const { seq, message } of frames) {
      after.handle({
        type: 'message',
        sessionId: 'chat-1',
        observedAt: 200_000 + seq,
        message
      })
    }
    saved.drain()
    expect(measurement()).toEqual([{ startedAt: 1_000, completedAt: 1_250 }])
  }
)

it('retains durable observations through queued producer corrections and late app decoration', () => {
  const saved = openStopJournal({ deferred: true })
  journal = saved
  const identity = claudeToolIdentity('provider-1', 'late-tool')
  const tool = { id: 'late-tool', name: 'mcp__demo__check', input: {} }
  const body = claudeToolBody({
    tool,
    result: { toolUseId: tool.id, output: 'done', failed: false }
  })
  const placement = { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  saved.sink.appendItem(identity, { ...body, observedTiming: { startedAt: 1_000 } }, placement)
  saved.drain()
  const correction = claudeProvisionalCorrectionWriter(saved.sink)
  const options = { ...placement, agentId: 'canonical-child', producerKind: 'agent' as const }
  const completion = { ...body, observedTiming: { startedAt: 1_000, completedAt: 1_250 } }
  saved.reject(true)
  expect(correction(identity, completion, options)).toBe(false)
  saved.reject(false)
  expect(correction(identity, completion, options)).toBe(true)
  expect(correction(identity, body, options)).toBe(true)
  writeMcpAppRow(
    saved.sink,
    identity,
    {
      ...body,
      mcpApp: {
        server: 'demo',
        tool: 'check',
        resourceUri: 'ui://demo/check',
        snapshotPath: '/seeded/snapshot.json',
        documentPath: '/seeded/document.html'
      }
    },
    options,
    { keepsSavedToolTiming: true }
  )
  saved.drain()
  expect(saved.items()[0]).toMatchObject({
    agentId: 'canonical-child',
    body: {
      observedTiming: { startedAt: 1_000, completedAt: 1_250 },
      mcpApp: { server: 'demo' }
    }
  })
  const unfinished = claudeToolIdentity('provider-1', 'unseen-call')
  saved.sink.appendItem(
    unfinished,
    { ...body, callId: 'unseen-call', state: 'running', observedTiming: { startedAt: 2_000 } },
    placement
  )
  writeClaudeUnseenToolResult(saved.sink, unfinished, { ...body, callId: 'unseen-call' }, placement)
  saved.drain()
  expect(saved.items()[1]?.body).toMatchObject({
    state: 'completed',
    observedTiming: { startedAt: 2_000 }
  })
})
