import { describe, expect, it } from 'vitest'
import { readAgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import { claudePromptUuidForSubmission } from '../lifecycle/claude-structured-session-id'
import type {
  AgentJournalSubmission,
  AgentJournalTurnLifecycle
} from '#shared/agent-session/journal/agent-session-journal-types'
import { connectorReplyTurnOutcome } from '#shared/agent-session/journal/journal-connector-reply-turn'
import { readAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import { botGroupCompletedText } from '#shared/bots/groups/bot-group'
import { botGroupTurnItems } from '#shared/bots/groups/bot-group-journal'
import { keptInit, openClaudeSessionHarness } from './claude-steer-handoff.test-support'
import { structuredAgentSessionCommandTurn } from '#shared/agent-session/view/structured-agent-session-command-turn-identity'

function sentUuid(message: Record<string, unknown> | undefined): string {
  if (typeof message?.uuid !== 'string') {
    throw new Error('expected dispatched Claude message to carry a string uuid')
  }
  return message.uuid
}

function openHarness(options?: { holdInterrupt?: boolean }) {
  const { adapter, sent, emit, startSession, writes, itemsById, lateSettlements, heldChanges } =
    openClaudeSessionHarness(options)

  const openFirstTurn = async (claudeCodeVersion: string | null = '2.1.339'): Promise<string> => {
    await adapter.dispatch({
      sessionId: 'chat-1',
      clientMessageId: 'client-1',
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'merge it' }] },
      fence: 1
    })
    const promptUuid = sentUuid(sent[0])
    emit(10_747, {
      type: 'system',
      subtype: 'session_state_changed',
      state: 'running',
      uuid: 'st-1'
    })
    emit(10_750, {
      type: 'command_lifecycle',
      command_uuid: promptUuid,
      state: 'queued',
      uuid: 'lc-1'
    })
    emit(10_755, {
      type: 'command_lifecycle',
      command_uuid: promptUuid,
      state: 'started',
      uuid: 'lc-2'
    })
    emit(10_770, {
      type: 'system',
      subtype: 'init',
      model: 'claude-haiku-4-5-20251001',
      permissionMode: 'default',
      ...(claudeCodeVersion ? { claude_code_version: claudeCodeVersion } : {}),
      uuid: 'init-1'
    })
    emit(10_787, { type: 'system', subtype: 'status', status: 'requesting', uuid: 'status-1' })
    emit(11_872, {
      type: 'user',
      uuid: promptUuid,
      isReplay: true,
      message: { role: 'user', content: [{ type: 'text', text: 'merge it' }] }
    })
    emit(11_873, {
      type: 'stream_event',
      uuid: 'se-1',
      event: {
        type: 'message_start',
        message: {
          id: 'msg_1',
          type: 'message',
          role: 'assistant',
          model: 'claude-haiku-4-5-20251001',
          content: []
        }
      }
    })
    emit(11_873, {
      type: 'stream_event',
      uuid: 'se-2',
      event: {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'thinking', thinking: '' }
      }
    })
    return promptUuid
  }

  const turnWrites = (): AgentJournalTurnLifecycle[] =>
    writes.flatMap((write) => {
      const turn = readAgentJournalTurn(write.body)
      return turn ? [turn] : []
    })

  const finalTurns = (): AgentJournalTurnLifecycle[] =>
    [...itemsById.values()].flatMap(({ body }) => {
      const turn = readAgentJournalTurn(body)
      return turn ? [turn] : []
    })

  const failureKinds = (): (string | undefined)[] =>
    [...itemsById.values()].flatMap(({ body }) =>
      body.kind === 'status' && body.tone === 'error'
        ? [readAgentSessionFailureFact('failure' in body ? body.failure : undefined)?.kind]
        : []
    )

  return {
    adapter,
    sent,
    emit,
    startSession,
    openFirstTurn,
    turnWrites,
    finalTurns,
    failureKinds,
    itemsById,
    lateSettlements,
    heldChanges
  }
}

function acceptedSubmissions(h: ReturnType<typeof openHarness>): AgentJournalSubmission[] {
  return h.lateSettlements.map((settlement) => {
    if (!('providerIdentity' in settlement)) {
      throw new Error(`Expected an accepted dispatch for ${settlement.clientMessageId}`)
    }
    const { clientMessageId, answeredInTurn } = settlement
    return {
      clientMessageId,
      fence: 1,
      payloadFingerprint: clientMessageId,
      dispatchState: 'accepted',
      providerItemId: agentJournalItemKey(settlement.providerIdentity),
      reason: null,
      submittedAt: 1,
      resolvedAt: 2,
      answeredInTurn: answeredInTurn && {
        turnItemId: agentJournalItemKey(answeredInTurn.turn),
        via: answeredInTurn.via
      }
    }
  })
}

function sendText(h: ReturnType<typeof openHarness>, clientMessageId: string, text: string) {
  return h.adapter.dispatch({
    sessionId: 'chat-1',
    clientMessageId,
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] },
    fence: 1
  })
}

function emitEcho(h: ReturnType<typeof openHarness>, at: number, uuid: string, text: string) {
  h.emit(at, {
    type: 'user',
    uuid,
    isReplay: true,
    message: { role: 'user', content: [{ type: 'text', text }] }
  })
}

/** A provider cycle whose first output precedes the echo of the send that opened it. */
function emitCycleEchoedAfterOutput(
  h: ReturnType<typeof openHarness>,
  cycle: { at: number; id: string; reply: string; promptUuid: string; prompt: string }
) {
  const { at, id, reply } = cycle
  h.emit(at, { type: 'system', subtype: 'init', uuid: `init-${id}` })
  h.emit(at + 1, {
    type: 'stream_event',
    uuid: `se-${id}`,
    event: { type: 'message_start', message: { id: `msg_${id}`, role: 'assistant', content: [] } }
  })
  h.emit(at + 2, {
    type: 'assistant',
    uuid: `asst-${id}`,
    message: { id: `msg_${id}`, role: 'assistant', content: [{ type: 'text', text: reply }] }
  })
  emitEcho(h, at + 3, cycle.promptUuid, cycle.prompt)
}

it.each([
  { cli: 'reports command_lifecycle', lifecycle: true },
  { cli: 'never reports command_lifecycle', lifecycle: false }
])(
  'keeps group reply text with the opener echoed after output: CLI $cli',
  async ({ lifecycle }) => {
    const h = openHarness()
    await h.startSession()
    await sendText(h, 'opener', 'What changed?')
    const openerUuid = sentUuid(h.sent[0])
    if (lifecycle) {
      h.emit(10_755, { type: 'command_lifecycle', command_uuid: openerUuid, state: 'started' })
    }
    emitCycleEchoedAfterOutput(h, {
      at: 11_872,
      id: '1',
      reply: 'One room reply',
      promptUuid: openerUuid,
      prompt: 'What changed?'
    })
    await sendText(h, 'follow-up', 'Include details')
    emitEcho(h, 11_876, sentUuid(h.sent[1]), 'Include details')
    h.emit(11_877, {
      type: 'result',
      subtype: 'success',
      is_error: false,
      uuid: 'res-1',
      user_message_uuid: openerUuid
    })

    expect(h.finalTurns()).toMatchObject([{ state: 'completed', outcome: 'success' }])
    const submissions = acceptedSubmissions(h)
    const snapshot = { items: [...h.itemsById.values()], submissions }
    expect.soft(botGroupCompletedText(botGroupTurnItems(snapshot, 'opener'))).toBe('One room reply')
    expect(submissions).toMatchObject([
      { clientMessageId: 'opener', answeredInTurn: { via: 'start' } },
      { clientMessageId: 'follow-up', answeredInTurn: { via: 'steer' } }
    ])
  }
)

it('keeps the opener on its reply when a send made after output began is echoed first', async () => {
  const h = openHarness()
  await h.startSession()
  await sendText(h, 'opener', 'What changed?')
  h.emit(1, { type: 'system', subtype: 'init', uuid: 'init-1' })
  h.emit(2, {
    type: 'assistant',
    uuid: 'asst-1',
    message: { id: 'msg_1', role: 'assistant', content: [{ type: 'text', text: 'One room reply' }] }
  })
  await sendText(h, 'follow-up', 'Include details')
  emitEcho(h, 3, sentUuid(h.sent[1]), 'Include details')
  emitEcho(h, 4, sentUuid(h.sent[0]), 'What changed?')
  h.emit(5, { type: 'result', subtype: 'success', is_error: false, uuid: 'res-1' })

  const submissions = acceptedSubmissions(h)
  expect(submissions).toMatchObject([
    { clientMessageId: 'follow-up', answeredInTurn: { via: 'steer' } },
    { clientMessageId: 'opener', answeredInTurn: { via: 'start' } }
  ])
  const snapshot = { items: [...h.itemsById.values()], submissions }
  expect(botGroupCompletedText(botGroupTurnItems(snapshot, 'opener'))).toBe('One room reply')
  expect(botGroupCompletedText(botGroupTurnItems(snapshot, 'follow-up'))).toBeNull()
})

it('credits a mid-turn send with the cycle it opens when the CLI never reports command_lifecycle', async () => {
  const h = openHarness()
  await h.startSession()
  await sendText(h, 'opener', 'What changed?')
  emitCycleEchoedAfterOutput(h, {
    at: 1,
    id: '1',
    reply: 'First reply',
    promptUuid: sentUuid(h.sent[0]),
    prompt: 'What changed?'
  })
  await sendText(h, 'follow-up', 'Include details')
  expect(h.sent[1]).toMatchObject({ priority: 'now' })
  h.emit(5, { type: 'result', subtype: 'success', is_error: false, uuid: 'res-1' })
  emitCycleEchoedAfterOutput(h, {
    at: 6,
    id: '2',
    reply: 'Second reply',
    promptUuid: sentUuid(h.sent[1]),
    prompt: 'Include details'
  })
  h.emit(10, { type: 'result', subtype: 'success', is_error: false, uuid: 'res-2' })

  expect(h.finalTurns()).toMatchObject([{ state: 'completed' }, { state: 'completed' }])
  const submissions = acceptedSubmissions(h)
  const snapshot = { items: [...h.itemsById.values()], submissions }
  expect(botGroupCompletedText(botGroupTurnItems(snapshot, 'follow-up'))).toBe('Second reply')
  expect(submissions).toMatchObject([
    { clientMessageId: 'opener', answeredInTurn: { via: 'start' } },
    { clientMessageId: 'follow-up', answeredInTurn: { via: 'start' } }
  ])
})

it('never credits a turn Claude opened itself to a send that waited through it', async () => {
  const h = openHarness()
  await h.startSession()
  h.emit(1, { type: 'system', subtype: 'init', uuid: 'init-1' })
  await sendText(h, 'waiting', 'Status?')
  h.emit(2, {
    type: 'stream_event',
    uuid: 'wake-1',
    event: { type: 'message_start', message: { id: 'msg_1', role: 'assistant', content: [] } }
  })
  const call = { type: 'tool_use', id: 'tool-1', name: 'Read', input: { file_path: '/tmp/a' } }
  h.emit(3, {
    type: 'assistant',
    uuid: 'asst-1',
    message: { id: 'msg_1', role: 'assistant', content: [call] }
  })
  h.emit(4, {
    type: 'user',
    uuid: 'tool-result-1',
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: 'done' }]
    }
  })
  emitEcho(h, 5, sentUuid(h.sent[0]), 'Status?')
  h.emit(6, { type: 'result', subtype: 'success', is_error: false, uuid: 'res-1' })

  const submissions = acceptedSubmissions(h)
  expect(submissions).toMatchObject([
    { clientMessageId: 'waiting', answeredInTurn: { via: 'steer' } }
  ])
  expect(h.finalTurns()).toMatchObject([
    { turnId: 'wake-1', userItemId: submissions[0]!.answeredInTurn!.turnItemId }
  ])
})

it.each([
  { order: 'before the next cycle starts', firstEchoAfterStart: false },
  { order: 'after the next cycle starts', firstEchoAfterStart: true }
])(
  'never credits a self-opened turn to sends that cut it off: first echo $order',
  async ({ firstEchoAfterStart }) => {
    const h = openHarness()
    await h.startSession()
    h.emit(1, { type: 'system', subtype: 'init', uuid: 'init-1' })
    h.emit(2, {
      type: 'stream_event',
      uuid: 'wake-1',
      event: { type: 'message_start', message: { id: 'msg_1', role: 'assistant', content: [] } }
    })
    h.emit(3, {
      type: 'assistant',
      uuid: 'asst-1',
      message: { id: 'msg_1', role: 'assistant', content: [{ type: 'text', text: 'wake text' }] }
    })
    await sendText(h, 'first', 'Status?')
    await sendText(h, 'second', 'Include details')
    h.emit(4, {
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      terminal_reason: 'aborted_streaming',
      uuid: 'res-1'
    })
    if (!firstEchoAfterStart) {
      emitEcho(h, 5, sentUuid(h.sent[0]), 'Status?')
    }
    h.emit(6, { type: 'system', subtype: 'init', uuid: 'init-2' })
    h.emit(7, {
      type: 'stream_event',
      uuid: 'se-2',
      event: { type: 'message_start', message: { id: 'msg_2', role: 'assistant', content: [] } }
    })
    if (firstEchoAfterStart) {
      emitEcho(h, 8, sentUuid(h.sent[0]), 'Status?')
    }
    emitEcho(h, 9, sentUuid(h.sent[1]), 'Include details')
    h.emit(10, {
      type: 'assistant',
      uuid: 'asst-2',
      message: { id: 'msg_2', role: 'assistant', content: [{ type: 'text', text: 'reply' }] }
    })
    h.emit(11, { type: 'result', subtype: 'success', is_error: false, uuid: 'res-2' })

    expect(h.finalTurns()).toMatchObject([{ state: 'completed', outcome: 'success' }])
    const submissions = acceptedSubmissions(h)
    expect(submissions.map((submission) => submission.answeredInTurn?.via)).toEqual([
      'steer',
      'steer'
    ])
    const snapshot = { items: [...h.itemsById.values()], submissions }
    expect(botGroupCompletedText(botGroupTurnItems(snapshot, 'first'))).toBeNull()
    expect(botGroupCompletedText(botGroupTurnItems(snapshot, 'second'))).toBeNull()
  }
)

describe('Claude steer handoff when a steer aborts before assistant output', () => {
  it('replays Trial 1 frames as one steered turn instead of a cancelled stop', async () => {
    const h = openHarness()
    await h.startSession()
    const promptUuid = await h.openFirstTurn()

    await expect(
      h.adapter.dispatch({
        sessionId: 'chat-1',
        clientMessageId: 'client-2',
        body: {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: 'also fix coderabbit issues' }]
        },
        fence: 1
      })
    ).resolves.toMatchObject({ state: 'admitted' })
    const steerUuid = sentUuid(h.sent[1])
    expect(h.sent[1]).toMatchObject({ uuid: steerUuid, priority: 'now' })

    // Captured Trial 1 frames: steer aborts streaming before any assistant message is written.
    h.emit(11_980, {
      type: 'command_lifecycle',
      command_uuid: steerUuid,
      state: 'queued',
      uuid: 'lc-3'
    })
    h.emit(11_982, {
      type: 'stream_event',
      uuid: 'se-3',
      event: { type: 'content_block_stop', index: 0 }
    })
    h.emit(11_982, {
      type: 'stream_event',
      uuid: 'se-4',
      event: { type: 'message_delta', delta: { stop_reason: null } }
    })
    h.emit(11_982, {
      type: 'stream_event',
      uuid: 'se-5',
      event: { type: 'message_stop' }
    })
    h.emit(11_983, {
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      terminal_reason: 'aborted_streaming',
      duration_ms: 1233,
      num_turns: 1,
      uuid: 'res-1',
      user_message_uuid: promptUuid,
      errors: ['[ede_diagnostic] result_type=user last_content_type=n/a stop_reason=null']
    })

    // Turn 1 must stay open across the steer-induced abort, never writing a cancellation.
    expect(h.turnWrites().some((turn) => turn.outcome === 'cancellation')).toBe(false)
    expect(h.finalTurns()).toHaveLength(1)
    expect(h.finalTurns()[0]).toMatchObject({ state: 'running' })

    h.emit(11_985, {
      type: 'command_lifecycle',
      command_uuid: promptUuid,
      state: 'cancelled',
      uuid: 'lc-4'
    })
    h.emit(11_986, {
      type: 'command_lifecycle',
      command_uuid: steerUuid,
      state: 'started',
      uuid: 'lc-5'
    })
    h.emit(11_990, {
      type: 'system',
      subtype: 'init',
      model: 'claude-haiku-4-5-20251001',
      permissionMode: 'default',
      uuid: 'init-2'
    })
    h.emit(11_997, { type: 'system', subtype: 'status', status: 'requesting', uuid: 'status-2' })
    h.emit(12_884, {
      type: 'user',
      uuid: steerUuid,
      isReplay: true,
      message: { role: 'user', content: [{ type: 'text', text: 'also fix coderabbit issues' }] }
    })
    h.emit(13_660, {
      type: 'assistant',
      uuid: 'asst-1',
      message: {
        id: 'msg_2',
        role: 'assistant',
        model: 'claude-haiku-4-5-20251001',
        content: [{ type: 'text', text: 'ALPHA' }]
      }
    })
    h.emit(13_666, {
      type: 'result',
      subtype: 'success',
      is_error: false,
      terminal_reason: 'completed',
      duration_ms: 1680,
      num_turns: 1,
      result: 'ALPHA',
      uuid: 'res-2',
      user_message_uuid: steerUuid
    })
    h.emit(13_667, {
      type: 'command_lifecycle',
      command_uuid: steerUuid,
      state: 'completed',
      uuid: 'lc-6'
    })
    h.emit(13_668, {
      type: 'system',
      subtype: 'session_state_changed',
      state: 'idle',
      uuid: 'st-2'
    })

    const turns = h.finalTurns()
    expect(turns).toHaveLength(1)
    expect(turns[0]).toMatchObject({ state: 'completed', outcome: 'success' })
    expect(h.turnWrites().some((turn) => turn.outcome === 'cancellation')).toBe(false)

    const steerSettlement = h.lateSettlements.find(
      (settlement) => settlement.clientMessageId === 'client-2'
    )
    expect(steerSettlement).toMatchObject({
      clientMessageId: 'client-2',
      answeredInTurn: { via: 'steer' }
    })

    expect(
      connectorReplyTurnOutcome({
        outcome: turns[0]!.outcome!,
        steered: turns[0]!.steered,
        prose: 'ALPHA',
        bot: true
      })
    ).toEqual({ outcome: 'answered', prose: 'ALPHA' })
  })

  it('still cancels a turn on a real user Stop that ends in idle', async () => {
    const h = openHarness()
    await h.startSession()
    const promptUuid = await h.openFirstTurn()

    h.emit(12_100, {
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      terminal_reason: 'aborted_streaming',
      duration_ms: 1200,
      num_turns: 1,
      uuid: 'res-stop',
      user_message_uuid: promptUuid
    })
    h.emit(12_105, {
      type: 'system',
      subtype: 'session_state_changed',
      state: 'idle',
      uuid: 'st-idle'
    })

    const turns = h.finalTurns()
    expect(turns).toHaveLength(1)
    expect(turns[0]).toMatchObject({ state: 'interrupted', outcome: 'cancellation' })
    expect(turns[0]!.steered).toBeUndefined()
    expect(
      connectorReplyTurnOutcome({
        outcome: turns[0]!.outcome!,
        steered: turns[0]!.steered,
        prose: '',
        bot: true
      })
    ).toEqual({ outcome: 'cancelled' })
  })
})

const idle = { type: 'system', subtype: 'session_state_changed', state: 'idle' }
const result = { type: 'result', subtype: 'success', uuid: 'other' }

/** A queued /compact that has already sat through another reply's result and idle. */
async function openQueuedCompact(peerFrame?: Record<string, unknown>) {
  const h = openHarness()
  await h.startSession()
  const turn = structuredAgentSessionCommandTurn('cmd')
  await h.adapter.compact({
    sessionId: 'chat-1',
    fence: 1,
    command: {
      ...turn,
      clientMessageId: 'cmd',
      running: { kind: 'turn', turnId: turn.turnId, state: 'running', startedAt: 2 }
    }
  })
  const uuid = sentUuid(h.sent[0])
  const lifecycle = (state: string) =>
    h.emit(state === 'queued' ? 5 : 8, { type: 'command_lifecycle', command_uuid: uuid, state })
  lifecycle('queued')
  if (peerFrame) {
    h.emit(5, peerFrame)
  }
  h.emit(6, { ...result, uuid: 'peer', origin: { kind: 'peer' } })
  h.emit(7, idle)
  expect(h.turnWrites()).toEqual([])
  expect(h.lateSettlements).toEqual([])
  expect(h.failureKinds()).toEqual([])
  return { h, uuid, lifecycle }
}

it('keeps a queued compact through another reply and idle until its own end', async () => {
  const { h, uuid, lifecycle } = await openQueuedCompact()
  lifecycle('started')
  h.emit(9, { type: 'system', subtype: 'compact_boundary', uuid: 'boundary' })
  h.emit(10, { ...result, uuid: 'own', user_message_uuid: 'other', user_message_uuids: [uuid] })
  expect(h.turnWrites().map((t) => t.outcome)).toEqual(['success'])
  expect(h.lateSettlements).toMatchObject([{ clientMessageId: 'cmd', providerIdentity: { uuid } }])
  expect(h.failureKinds()).toEqual([])

  for (const state of ['refused', 'discarded', 'cancelled', 'completed', 'started']) {
    const attempt = await openQueuedCompact()
    if (state === 'cancelled') {
      await attempt.h.adapter.cancelTurn({ sessionId: 'chat-1', turnId: 'compact:cmd', fence: 1 })
    }
    attempt.lifecycle(state)
    attempt.h.emit(11, idle)
    expect(
      attempt.h.turnWrites().map((t) => t.state),
      state
    ).toEqual(['completed'])
  }
})

const statusTexts = (h: ReturnType<typeof openHarness>) =>
  [...h.itemsById.values()].flatMap(({ body }) => (body.kind === 'status' ? [body.text] : []))

it('shows why a started compact failed when its error result names no input', async () => {
  const { h, lifecycle } = await openQueuedCompact()
  lifecycle('started')
  h.emit(9, { ...result, subtype: 'error_during_execution', is_error: true, uuid: 'own' })
  h.emit(10, idle)
  expect(h.turnWrites().map((t) => t.outcome)).toEqual(['failure'])
  expect(statusTexts(h)).toEqual(['claude · message:result:error_during_execution'])
})

it("shows another reply's compaction and the command's own failure apart", async () => {
  const boundary = { type: 'system', subtype: 'compact_boundary', uuid: 'boundary' }
  const { h, uuid, lifecycle } = await openQueuedCompact(boundary)
  expect(statusTexts(h)).toEqual(['Context compacted'])
  lifecycle('started')
  h.emit(9, { type: 'system', subtype: 'status', compact_result: 'failed', compact_error: 'boom' })
  h.emit(10, { ...result, uuid: 'own', user_message_uuids: [uuid] })
  h.emit(11, idle)
  expect(h.turnWrites().map((t) => t.outcome)).toEqual(['failure'])
  expect(statusTexts(h)).toEqual(['Context compacted', 'Compaction failed: boom.'])
})

it("shows a compact's own failure after another reply hit a usage limit", async () => {
  const { h, uuid, lifecycle } = await openQueuedCompact({
    type: 'rate_limit_event',
    rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: 4_102_444_800 }
  })
  lifecycle('started')
  h.emit(9, { type: 'system', subtype: 'status', compact_result: 'failed', compact_error: 'boom' })
  h.emit(10, { ...result, uuid: 'own', user_message_uuids: [uuid] })
  expect(statusTexts(h)).toEqual(['Compaction failed: boom.'])
})

it("keeps a started compact's evidence through a result naming another input", async () => {
  const { h, uuid, lifecycle } = await openQueuedCompact()
  lifecycle('started')
  h.emit(9, { type: 'system', subtype: 'compact_boundary', uuid: 'boundary' })
  h.emit(10, { ...result, uuid: 'late', user_message_uuid: 'foreign' })
  h.emit(11, { ...result, uuid: 'own', user_message_uuid: uuid })
  expect(h.turnWrites().map((t) => t.outcome)).toEqual(['success'])
  expect(statusTexts(h)).toEqual(['Context compacted'])
})

it('ends a held compact when Claude drops it and sends no further idle', async () => {
  for (const state of ['refused', 'discarded', 'cancelled', 'completed']) {
    const { h, lifecycle } = await openQueuedCompact()
    lifecycle(state)
    expect(
      h.turnWrites().map((t) => t.state),
      state
    ).toEqual(['completed'])
  }
})

it('ends a compact as cancelled when Stop names no turn', async () => {
  const { h, uuid, lifecycle } = await openQueuedCompact()
  lifecycle('started')
  await h.adapter.cancelTurn({ sessionId: 'chat-1', fence: 1 })
  h.emit(9, { ...result, uuid: 'own', user_message_uuid: uuid })
  expect(h.turnWrites().map((t) => t.outcome)).toEqual(['cancellation'])
  expect(statusTexts(h)).toEqual([])
})

it("keeps a compact's failure when a stale Stop is turned away", async () => {
  const { h, uuid, lifecycle } = await openQueuedCompact()
  lifecycle('started')
  await h.adapter.cancelTurn({ sessionId: 'chat-1', fence: 0 })
  h.emit(9, { ...result, uuid: 'own', user_message_uuid: uuid })
  expect(h.turnWrites().map((t) => t.outcome)).toEqual(['failure'])
  expect(statusTexts(h)).toEqual(['Compaction completion is unconfirmed.'])
})

const KEPT_SESSION_ID = '00000000-0000-4000-8000-00000000c1a1'

function keptPromptUuid(clientMessageId: string): string {
  return claudePromptUuidForSubmission('chat-1', agentJournalSubmissionKey(clientMessageId))
}

function keptOpenerKey(clientMessageId: string): string {
  return `claude:${KEPT_SESSION_ID}:${keptPromptUuid(clientMessageId)}`
}

async function reopenKeptClaude(
  sends: { id: string; state?: 'pending' | 'unknown' }[],
  initLine?: string
) {
  const h = openClaudeSessionHarness({
    kept: {
      items: [],
      submissions: sends.map(({ id, state = 'pending' }) => ({
        clientMessageId: id,
        dispatchState: state
      })),
      unansweredSends: sends.map(({ id }) => ({ clientMessageId: id, requestedAt: 100 })),
      initLine
    }
  })
  await h.startSession()
  let at = 20_000
  const emit = (message: Record<string, unknown>) => h.emit((at += 10), message)
  return {
    started: (id: string) =>
      emit({
        type: 'command_lifecycle',
        command_uuid: keptPromptUuid(id),
        state: 'started',
        uuid: `s-${id}`
      }),
    ends: (id: string, state: string) =>
      emit({
        type: 'command_lifecycle',
        command_uuid: keptPromptUuid(id),
        state,
        uuid: `e-${id}`
      }),
    init: () => emit({ type: 'system', subtype: 'init', model: 'm', uuid: `i-${at}` }),
    mintedEcho: (text: string) =>
      emit({
        type: 'user',
        uuid: `minted-${at}`,
        isReplay: true,
        message: { role: 'user', content: [{ type: 'text', text }] }
      }),
    echo: (id: string) =>
      emit({
        type: 'user',
        uuid: keptPromptUuid(id),
        isReplay: true,
        message: { role: 'user', content: [{ type: 'text', text: id }] }
      }),
    output: (key: string) => {
      emit({
        type: 'stream_event',
        uuid: `o-${key}`,
        event: {
          type: 'message_start',
          message: { id: key, type: 'message', role: 'assistant', content: [] }
        }
      })
      emit({
        type: 'assistant',
        uuid: `a-${key}`,
        message: { id: key, role: 'assistant', content: [{ type: 'text', text: key }] }
      })
      emit({ type: 'stream_event', uuid: `x-${key}`, event: { type: 'message_stop' } })
    },
    result: (id?: string) =>
      emit({
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'ok',
        uuid: `r-${at}`,
        ...(id
          ? { user_message_uuid: keptPromptUuid(id), user_message_uuids: [keptPromptUuid(id)] }
          : {})
      }),
    idle: () =>
      emit({ type: 'system', subtype: 'session_state_changed', state: 'idle', uuid: `d-${at}` }),
    turns: () =>
      [...h.itemsById.values()].flatMap(({ body }) => {
        const turn = readAgentJournalTurn(body)
        return turn ? [{ opener: turn.userItemId, state: turn.state }] : []
      }),
    holds: () => h.adapter.holdsDispatch('chat-1'),
    settlements: () => h.lateSettlements
  }
}

it('names each turn by its own message when a kept Claude reopens with two sends waiting', async () => {
  const c = await reopenKeptClaude([{ id: 'job' }, { id: 'second' }])
  c.echo('job')
  c.output('m1')
  c.result('job')
  c.ends('job', 'completed')
  expect(c.holds()).toBe(true)

  c.started('second')
  c.init()
  c.echo('second')
  c.output('m2')
  c.result('second')
  c.idle()
  expect(c.turns().map((turn) => turn.opener)).toEqual([
    keptOpenerKey('job'),
    keptOpenerKey('second')
  ])
  expect(c.holds()).toBe(false)
})

it('keeps a waiting pre-reopen message off a turn Claude starts by itself', async () => {
  const c = await reopenKeptClaude([{ id: 'job' }])
  c.init()
  c.output('wake')
  c.result()
  expect(c.turns()[0]!.opener).toBe(`legacy:claude:${KEPT_SESSION_ID}:turn-lifecycle%3Ao-wake`)

  c.started('job')
  c.init()
  c.echo('job')
  c.output('m1')
  c.result('job')
  c.idle()
  expect(c.turns()[1]!.opener).toBe(keptOpenerKey('job'))
})

it('leaves a pre-reopen send in doubt when Claude repeats queued and then cancels it', async () => {
  const c = await reopenKeptClaude([{ id: 'job' }])
  c.ends('job', 'queued')
  c.ends('job', 'cancelled')
  expect(c.settlements()).toMatchObject([{ clientMessageId: 'job', state: 'unknown' }])
})

it.each([
  { claude: 'old', earlier: 0, initLine: keptInit('interrupt_receipt_v1'), held: false },
  { claude: 'old', earlier: 64, initLine: keptInit('interrupt_receipt_v1'), held: false },
  { claude: 'current', earlier: 0, initLine: keptInit('msg_lifecycle_v1'), held: true },
  { claude: 'current', earlier: 64, initLine: keptInit('msg_lifecycle_v1'), held: true },
  { claude: 'unknown', earlier: 0, initLine: undefined, held: true }
])('holds past idle: $held ($claude, $earlier lost)', async ({ earlier, initLine, held }) => {
  const lost = Array.from({ length: earlier }, (_, i) => `${i}`)
  const sends = lost.map((id) => ({ id, state: 'unknown' as const }))
  const c = await reopenKeptClaude([...sends, { id: 'job' }], initLine)
  c.mintedEcho('A background task finished.')
  c.idle()
  expect(c.holds()).toBe(held)
  expect(c.settlements()).toHaveLength(held ? 0 : 1)

  c.ends('job', 'queued')
  c.started('job')
  c.echo('job')
  c.result('job')
  expect(c.turns().some(({ opener }) => opener === keptOpenerKey('job'))).toBe(held)
})
