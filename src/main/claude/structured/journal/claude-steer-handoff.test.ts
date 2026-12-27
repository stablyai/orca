import { describe, expect, it } from 'vitest'
import { readAgentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalSubmission,
  AgentJournalTurnLifecycle
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { connectorReplyTurnOutcome } from '../../../../shared/agent-session/journal/journal-connector-reply-turn'
import { readAgentJournalTurn } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { botGroupCompletedText } from '../../../../shared/bots/groups/bot-group'
import { botGroupTurnItems } from '../../../../shared/bots/groups/bot-group-journal'
import { openClaudeSessionHarness } from './claude-steer-handoff.test-support'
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

it('keeps group reply text with the send that opened the turn before its echo', async () => {
  const h = openHarness()
  await h.startSession()
  const send = (clientMessageId: string, text: string) =>
    h.adapter.dispatch({
      sessionId: 'chat-1',
      clientMessageId,
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] },
      fence: 1
    })
  await send('opener', 'What changed?')
  const openerUuid = sentUuid(h.sent[0])
  h.emit(10_755, { type: 'command_lifecycle', command_uuid: openerUuid, state: 'started' })
  h.emit(10_770, { type: 'system', subtype: 'init', uuid: 'init-1' })
  h.emit(11_873, {
    type: 'stream_event',
    uuid: 'se-1',
    event: { type: 'message_start', message: { id: 'msg_1', role: 'assistant', content: [] } }
  })
  h.emit(11_874, {
    type: 'assistant',
    uuid: 'asst-1',
    message: { id: 'msg_1', role: 'assistant', content: [{ type: 'text', text: 'One room reply' }] }
  })
  h.emit(11_875, {
    type: 'user',
    uuid: openerUuid,
    isReplay: true,
    message: { role: 'user', content: [{ type: 'text', text: 'What changed?' }] }
  })
  await send('follow-up', 'Include details')
  h.emit(11_876, {
    type: 'user',
    uuid: sentUuid(h.sent[1]),
    isReplay: true,
    message: { role: 'user', content: [{ type: 'text', text: 'Include details' }] }
  })
  h.emit(11_877, {
    type: 'result',
    subtype: 'success',
    is_error: false,
    uuid: 'res-1',
    user_message_uuid: openerUuid
  })

  expect(h.finalTurns()).toMatchObject([{ state: 'completed', outcome: 'success' }])
  const submissions = h.lateSettlements.map<AgentJournalSubmission>((settlement) => {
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
  const snapshot = { items: [...h.itemsById.values()], submissions }
  expect.soft(botGroupCompletedText(botGroupTurnItems(snapshot, 'opener'))).toBe('One room reply')
  expect(submissions).toMatchObject([
    { clientMessageId: 'opener', answeredInTurn: { via: 'start' } },
    { clientMessageId: 'follow-up', answeredInTurn: { via: 'steer' } }
  ])
})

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

/** A /compact Claude has not reported yet, after another reply's result and idle. */
async function openUnreportedCompact() {
  const h = openHarness()
  await h.startSession()
  h.emit(1, { type: 'command_lifecycle', command_uuid: 'prior', state: 'completed' })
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
  h.emit(3, result)
  h.emit(4, idle)
  expect(h.turnWrites()).toEqual([])
  expect(h.lateSettlements).toEqual([])
  return { h, uuid: sentUuid(h.sent[0]) }
}

/** A queued /compact that has also sat through a peer's reply. */
async function openQueuedCompact(peerFrame?: Record<string, unknown>) {
  const { h, uuid } = await openUnreportedCompact()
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

it("keeps a compact's success when Claude never reports its lifecycle", async () => {
  const { h, uuid } = await openUnreportedCompact()
  h.emit(5, { type: 'system', subtype: 'compact_boundary', uuid: 'boundary' })
  h.emit(6, { ...result, uuid: 'own', user_message_uuid: uuid })
  h.emit(7, idle)
  expect(h.turnWrites().map((t) => t.outcome)).toEqual(['success'])
  expect(statusTexts(h)).toEqual(['Context compacted'])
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

it('ends an unreported compact on its own unnamed result', async () => {
  const { h } = await openUnreportedCompact()
  h.emit(5, { type: 'system', subtype: 'compact_boundary', uuid: 'boundary' })
  h.emit(6, { ...result, uuid: 'own' })
  h.emit(7, idle)
  expect(h.turnWrites().map((t) => t.outcome)).toEqual(['success'])
  expect(statusTexts(h)).toEqual(['Context compacted'])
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
