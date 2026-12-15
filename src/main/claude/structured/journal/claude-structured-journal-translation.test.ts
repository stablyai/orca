import { describe, expect, it } from 'vitest'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { isAgentSessionReplyBoundary } from '../../../../shared/agent-session/journal/agent-session-reply-boundary'
import { readAgentJournalTurn } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { foldToolMessages } from '../../../../shared/native-chat/tools/native-chat-tool-fold'
import {
  nativeChatTurnFold,
  nativeChatTurnFoldRow
} from '../../../../shared/native-chat/transcript/folding/native-chat-turn-fold'
import { nativeChatQuietTurns } from '../../../../shared/native-chat/transcript/turns/native-chat-quiet-turns'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import { createClaudeJournalTranslator } from './claude-structured-journal-translation'
import {
  claudeHasReplayContent,
  readClaudeMessageEnvelope
} from './claude-structured-item-translation'

type RecordedItem = {
  itemId: string
  body: AgentJournalItemBody
  turnKey: string | undefined
}

function createRecordingTranslator() {
  const items = new Map<string, RecordedItem>()
  const translator = createClaudeJournalTranslator({
    sink: {
      appendItem: (identity, body, options) => {
        const itemId = agentJournalItemKey(identity)
        const turnKey =
          options?.turnScope?.kind === 'turn' ? options.turnScope.turnItemId : undefined
        items.set(itemId, { itemId, body, turnKey })
      },
      appendTombstone: (identity) => {
        items.delete(agentJournalItemKey(identity))
      },
      publish: () => {}
    }
  })
  const frame = (observedAt: number, message: Record<string, unknown>, startsTurn?: true) =>
    translator.handle({
      type: 'message',
      sessionId: 'orca',
      observedAt,
      message: { session_id: 'claude-session', parent_tool_use_id: null, ...message },
      ...(startsTurn ? { startsTurn } : {})
    })
  return { translator, items, frame }
}

function toMessages(items: Map<string, RecordedItem>): {
  messages: NativeChatMessage[]
  turnKeys: (string | undefined)[]
} {
  const messages: NativeChatMessage[] = []
  const turnKeys: (string | undefined)[] = []
  for (const { itemId, body, turnKey } of items.values()) {
    if (body.kind === 'message') {
      messages.push({
        id: itemId,
        role: body.role,
        blocks: body.blocks,
        timestamp: 0,
        source: 'transcript'
      })
      turnKeys.push(turnKey)
    } else if (body.kind === 'tool-call') {
      messages.push({
        id: itemId,
        role: 'tool',
        blocks: [
          { type: 'tool-call', name: body.name, input: body.input, callId: body.callId },
          ...(body.output
            ? [{ type: 'tool-result' as const, output: body.output.head, callId: body.callId }]
            : [])
        ],
        timestamp: 0,
        source: 'transcript'
      })
      turnKeys.push(turnKey)
    } else if (body.kind === 'status') {
      messages.push({
        id: itemId,
        role: 'system',
        blocks: [
          {
            type: 'text',
            text: typeof body.text === 'string' ? body.text : '',
            ...(body.providerFrame ? { providerFrame: body.providerFrame } : {})
          }
        ],
        timestamp: 0,
        source: 'transcript'
      })
      turnKeys.push(turnKey)
    }
  }
  return { messages, turnKeys }
}

describe('createClaudeJournalTranslator disposal', () => {
  it('clears taskInvocations when the standalone translator is disposed', () => {
    const translator = createClaudeJournalTranslator({
      sink: {
        appendItem: () => {},
        appendTombstone: () => {},
        publish: () => {}
      }
    })

    translator.taskInvocations.observe({
      type: 'system',
      subtype: 'task_started',
      task_id: 'live-task',
      tool_use_id: 'run-live',
      task_type: 'local_bash',
      status: 'running'
    })
    translator.taskInvocations.observe({
      type: 'system',
      subtype: 'task_started',
      task_id: 'done-task',
      tool_use_id: 'run-done',
      task_type: 'local_bash',
      status: 'running'
    })
    translator.taskInvocations.observe({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'done-task',
      tool_use_id: 'run-done',
      status: 'completed'
    })

    expect(translator.taskInvocations.get('live-task')).toBeDefined()
    expect(translator.taskInvocations.get('done-task')).toBeDefined()

    translator.dispose()

    expect(translator.taskInvocations.get('live-task')).toBeUndefined()
    expect(translator.taskInvocations.get('live-task', 'run-live')).toBeUndefined()
    expect(translator.taskInvocations.get('done-task')).toBeUndefined()
    expect(translator.taskInvocations.get('done-task', 'run-done')).toBeUndefined()
  })
})

describe('createClaudeJournalTranslator hidden deliveries', () => {
  it('marks hidden deliveries as injected while preserving human-origin prompts that quote delivery text', () => {
    const envelope = readClaudeMessageEnvelope({
      type: 'user',
      session_id: 'claude-session',
      uuid: 'del-1',
      parent_tool_use_id: null,
      message: {
        role: 'user',
        content: '<cross-session-message from="worker">Done</cross-session-message>'
      }
    })
    expect(envelope?.isInjectedUserTurn).toBe(true)
    expect(envelope ? claudeHasReplayContent(envelope) : true).toBe(false)

    const humanEnvelope = readClaudeMessageEnvelope({
      type: 'user',
      session_id: 'claude-session',
      uuid: 'u-human-1',
      parent_tool_use_id: null,
      origin: { kind: 'human' },
      message: {
        role: 'user',
        content: 'Another Claude session sent a message: why did this fold?'
      }
    })
    expect(humanEnvelope?.isInjectedUserTurn).toBe(false)
    expect(humanEnvelope ? claudeHasReplayContent(humanEnvelope) : false).toBe(true)
  })

  it('lifts reopen suppression on an idle hidden delivery after a failed turn without system:init', () => {
    const { items, frame } = createRecordingTranslator()
    frame(1_000, { type: 'system', subtype: 'init', uuid: 'init-1' })
    frame(
      1_000,
      {
        type: 'user',
        uuid: 'u1',
        message: { role: 'user', content: [{ type: 'text', text: 'hi' }] }
      },
      true
    )
    frame(1_100, {
      type: 'assistant',
      uuid: 'a1',
      error: 'rate_limit',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: "You've hit your 5-hour limit · resets 3pm" }]
      }
    })
    frame(1_200, {
      type: 'result',
      subtype: 'success',
      uuid: 'r1',
      is_error: true,
      result: 'limit'
    })

    // Idle cross-session delivery arrives without a preceding system:init.
    frame(5_000, {
      type: 'user',
      uuid: 'del-1',
      message: {
        role: 'user',
        content: '<cross-session-message from="worker">Checks passed</cross-session-message>'
      }
    })
    frame(5_100, {
      type: 'assistant',
      uuid: 'a2',
      message: { role: 'assistant', content: [{ type: 'text', text: 'Wake reply.' }] }
    })
    frame(5_200, { type: 'result', subtype: 'success', uuid: 'r2', is_error: false })

    const turns = [...items.values()]
      .map((entry) => readAgentJournalTurn(entry.body))
      .filter((turn): turn is NonNullable<typeof turn> => turn !== null)
    expect(turns).toHaveLength(2)
    expect(turns[1]?.state).toBe('completed')
  })

  it('emits a reply boundary for a mid-turn hidden delivery after a words-only reply, preserving A1 across prose and NO_REPLY wakes', () => {
    const { items, frame } = createRecordingTranslator()
    frame(1_000, { type: 'system', subtype: 'init', uuid: 'init-1' })
    frame(
      1_000,
      {
        type: 'user',
        uuid: 'u1',
        message: { role: 'user', content: [{ type: 'text', text: 'Audit' }] }
      },
      true
    )
    frame(1_100, {
      type: 'assistant',
      uuid: 'a1',
      message: { role: 'assistant', content: [{ type: 'text', text: 'Settled answer A1.' }] }
    })
    frame(2_000, {
      type: 'user',
      uuid: 'del-mid',
      message: {
        role: 'user',
        content: '<cross-session-message from="worker">Update</cross-session-message>'
      }
    })
    frame(2_100, {
      type: 'assistant',
      uuid: 'a2-tool',
      message: {
        role: 'assistant',
        content: [
          { type: 'tool_use', id: 'toolu_wake', name: 'Read', input: { file_path: 'x.ts' } }
        ]
      }
    })
    frame(2_150, {
      type: 'user',
      uuid: 'u2-res',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'toolu_wake', content: 'ok' }]
      }
    })
    frame(2_200, {
      type: 'assistant',
      uuid: 'a2',
      message: { role: 'assistant', content: [{ type: 'text', text: 'Wake answer A2.' }] }
    })
    frame(2_300, { type: 'result', subtype: 'success', uuid: 'r1', is_error: false })

    const { messages, turnKeys } = toMessages(items)
    expect(messages.some(isAgentSessionReplyBoundary)).toBe(true)

    const folded = foldToolMessages(messages)
    const keys = folded.map((msg) => {
      const idx = messages.findIndex((m) => m.id === msg.id)
      return idx !== -1 ? turnKeys[idx] : undefined
    })
    const settled = new Set(keys.filter((k): k is string => k !== undefined))
    const fold = nativeChatTurnFold({
      rows: folded.map((msg, idx) => nativeChatTurnFoldRow(msg, keys[idx], undefined)),
      settledTurnKeys: settled,
      expandedTurnKeys: new Set()
    })
    const visibleAssistant = folded
      .filter((_, idx) => !fold.foldedRows.has(idx))
      .filter((msg) => msg.role === 'assistant')
      .map((msg) => msg.blocks.map((b) => ('text' in b ? b.text : '')).join(''))
    expect(visibleAssistant).toEqual(['Settled answer A1.', 'Wake answer A2.'])
  })

  it('keeps A1 visible on a mid-turn NO_REPLY wake while folding a NO_REPLY-only wake turn whole', () => {
    const withReport = createRecordingTranslator()
    withReport.frame(1_000, { type: 'system', subtype: 'init', uuid: 'init-1' })
    withReport.frame(
      1_000,
      {
        type: 'user',
        uuid: 'u1',
        message: { role: 'user', content: [{ type: 'text', text: 'Go' }] }
      },
      true
    )
    withReport.frame(1_100, {
      type: 'assistant',
      uuid: 'a1',
      message: { role: 'assistant', content: [{ type: 'text', text: 'Done with task.' }] }
    })
    withReport.frame(1_200, {
      type: 'user',
      uuid: 'del-q',
      message: { role: 'user', content: '<teammate-message>Heartbeat</teammate-message>' }
    })
    withReport.frame(1_300, {
      type: 'assistant',
      uuid: 'a2',
      message: { role: 'assistant', content: [{ type: 'text', text: 'NO_REPLY' }] }
    })
    withReport.frame(1_400, { type: 'result', subtype: 'success', uuid: 'r1', is_error: false })

    const reportView = toMessages(withReport.items)
    const reportTurnKey = reportView.turnKeys.find((k): k is string => k !== undefined)!
    const reportQuiet = nativeChatQuietTurns(
      reportView.messages,
      reportView.turnKeys,
      { [reportTurnKey]: { startedAt: 0, workedSeconds: 4, thinking: false } },
      () => false
    )
    expect(reportQuiet.turns.has(reportTurnKey)).toBe(false)

    // Quiet-only provider wake (NO_REPLY -> delivery -> NO_REPLY) still folds whole.
    const quietOnly = createRecordingTranslator()
    quietOnly.frame(1_000, { type: 'system', subtype: 'init', uuid: 'init-q' })
    quietOnly.frame(1_100, {
      type: 'assistant',
      uuid: 'aq1',
      message: { role: 'assistant', content: [{ type: 'text', text: 'NO_REPLY' }] }
    })
    quietOnly.frame(1_200, {
      type: 'user',
      uuid: 'del-q2',
      message: { role: 'user', content: '<teammate-message>Ping</teammate-message>' }
    })
    quietOnly.frame(1_300, {
      type: 'assistant',
      uuid: 'aq2',
      message: { role: 'assistant', content: [{ type: 'text', text: 'NO_REPLY' }] }
    })
    quietOnly.frame(1_400, { type: 'result', subtype: 'success', uuid: 'rq', is_error: false })

    const quietView = toMessages(quietOnly.items)
    const quietTurnKey = quietView.turnKeys.find((k): k is string => k !== undefined)!
    const quietResult = nativeChatQuietTurns(
      quietView.messages,
      quietView.turnKeys,
      { [quietTurnKey]: { startedAt: 0, workedSeconds: 4, thinking: false } },
      () => false
    )
    expect(quietResult.turns.has(quietTurnKey)).toBe(true)
  })

  it('does not emit a reply boundary for a mid-tool delivery after pre-tool narration', () => {
    const { items, frame } = createRecordingTranslator()
    frame(1_000, { type: 'system', subtype: 'init', uuid: 'init-1' })
    frame(
      1_000,
      {
        type: 'user',
        uuid: 'u1',
        message: { role: 'user', content: [{ type: 'text', text: 'Fix' }] }
      },
      true
    )
    frame(1_100, {
      type: 'assistant',
      uuid: 'a1-narr',
      message: {
        role: 'assistant',
        content: [
          { type: 'text', text: 'Checking the files...' },
          { type: 'tool_use', id: 'toolu_1', name: 'Read', input: { file_path: 'a.ts' } }
        ]
      }
    })
    frame(1_200, {
      type: 'user',
      uuid: 'del-midtool',
      message: { role: 'user', content: '<agent-message from="coord">FYI</agent-message>' }
    })
    frame(1_250, {
      type: 'user',
      uuid: 'u1-res',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'contents' }]
      }
    })
    frame(1_300, {
      type: 'assistant',
      uuid: 'a2',
      message: { role: 'assistant', content: [{ type: 'text', text: 'All fixed.' }] }
    })
    frame(1_400, { type: 'result', subtype: 'success', uuid: 'r1', is_error: false })

    const { messages } = toMessages(items)
    expect(messages.some(isAgentSessionReplyBoundary)).toBe(false)
  })

  it('tracks streamed root prose and clears on streamed tool_use before mid-turn deliveries', () => {
    const streamedWords = createRecordingTranslator()
    streamedWords.frame(1_000, { type: 'system', subtype: 'init', uuid: 'init-s' })
    streamedWords.frame(
      1_000,
      {
        type: 'user',
        uuid: 'u1',
        message: { role: 'user', content: [{ type: 'text', text: 'Go' }] }
      },
      true
    )
    streamedWords.frame(1_050, {
      type: 'stream_event',
      uuid: 'se-start',
      event: { type: 'message_start', message: { id: 'msg-s1' } }
    })
    streamedWords.frame(1_060, {
      type: 'stream_event',
      uuid: 'se-text',
      event: {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: 'Streamed settled answer.' }
      }
    })
    streamedWords.frame(1_100, {
      type: 'user',
      uuid: 'del-stream',
      message: {
        role: 'user',
        content: '<cross-session-message from="worker">Ping</cross-session-message>'
      }
    })
    expect(toMessages(streamedWords.items).messages.some(isAgentSessionReplyBoundary)).toBe(true)

    const streamedTool = createRecordingTranslator()
    streamedTool.frame(1_000, { type: 'system', subtype: 'init', uuid: 'init-st' })
    streamedTool.frame(
      1_000,
      {
        type: 'user',
        uuid: 'u1',
        message: { role: 'user', content: [{ type: 'text', text: 'Go' }] }
      },
      true
    )
    streamedTool.frame(1_050, {
      type: 'stream_event',
      uuid: 'se-start-2',
      event: { type: 'message_start', message: { id: 'msg-s2' } }
    })
    streamedTool.frame(1_060, {
      type: 'stream_event',
      uuid: 'se-text-2',
      event: {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: 'Checking files...' }
      }
    })
    streamedTool.frame(1_070, {
      type: 'stream_event',
      uuid: 'se-tool-start',
      event: {
        type: 'content_block_start',
        index: 1,
        content_block: { type: 'tool_use', id: 'toolu_s', name: 'Read', input: {} }
      }
    })
    streamedTool.frame(1_100, {
      type: 'user',
      uuid: 'del-stream-tool',
      message: {
        role: 'user',
        content: '<cross-session-message from="worker">Ping</cross-session-message>'
      }
    })
    expect(toMessages(streamedTool.items).messages.some(isAgentSessionReplyBoundary)).toBe(false)
  })
})
