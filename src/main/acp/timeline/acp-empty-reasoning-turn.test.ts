import { describe, expect, it } from 'vitest'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '../../../shared/agent-session/journal/agent-session-turn-notice'
import {
  nativeChatTurnFold,
  nativeChatTurnFoldRow
} from '../../../shared/native-chat/transcript/folding/native-chat-turn-fold'
import { nativeChatNoticeLook } from '../../../shared/native-chat/transcript/notices/native-chat-notice'
import { createProviderTimelineAssembler } from '../../native-chat/agent-session-timeline/provider-timeline-assembler'
import { AcpHistoryJournalOverlay } from '../history/acp-history-journal-overlay'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp-dialects/antigravity-dialect'
import { acpEmptyReasoningTurnNoticeText } from './acp-empty-reasoning-turn'
import { AcpTimelineTranslator } from './acp-timeline-translator'

const SESSION_ID = 'acp-session-1'

const thought = (text: string, messageId?: string) => ({
  sessionId: SESSION_ID,
  update: {
    sessionUpdate: 'agent_thought_chunk',
    content: { type: 'text', text },
    ...(messageId ? { messageId } : {})
  }
})

const message = (text: string, messageId?: string) => ({
  sessionId: SESSION_ID,
  update: {
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text },
    ...(messageId ? { messageId } : {})
  }
})

const emptyNotices = (events: ReturnType<AcpTimelineTranslator['promptResult']>) =>
  events.flatMap((event) =>
    event.type === 'item.update' &&
    event.item.startsWith('empty-reply:') &&
    event.body.kind === 'status'
      ? [event]
      : []
  )

describe('AcpTimelineTranslator empty reasoning turns', () => {
  it('emits an unfolded warning notice when a prompted turn ends with reasoning and whitespace-only assistant text ("\\n")', () => {
    const translator = new AcpTimelineTranslator({
      sessionId: SESSION_ID,
      dialect: ANTIGRAVITY_ACP_DIALECT,
      agentName: 'Antigravity'
    })
    const overlay = new AcpHistoryJournalOverlay()
    const assembler = createProviderTimelineAssembler({
      sink: overlay.sink,
      sessionId: 'orca-session-1',
      agent: 'antigravity',
      generation: 'gen-1',
      namespace: SESSION_ID,
      schedule: () => () => {}
    })
    const apply = (events: ReturnType<AcpTimelineTranslator['notification']>) => {
      for (const event of events) {
        assembler.apply(event)
      }
      return events
    }

    const opened = translator.openPrompt('msg-1', 100)
    apply(opened.events)
    apply(
      translator.notification('session/update', thought('Analyzing the question...', 'step-1'), 110)
    )
    apply(
      translator.notification('session/update', thought('Drafting the answer...', 'step-1'), 120)
    )
    apply(translator.notification('session/update', message('\n', 'step-2'), 130))

    const endEvents = apply(translator.promptResult('msg-1', { stopReason: 'end_turn' }, 140))
    assembler.flush()

    const warnings = emptyNotices(endEvents)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toEqual({
      type: 'item.update',
      item: 'empty-reply:prompt:msg-1',
      body: {
        kind: 'status',
        tone: 'warning',
        presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION,
        text: acpEmptyReasoningTurnNoticeText('Antigravity')
      },
      join: { thread: SESSION_ID, turn: 'prompt:msg-1' }
    })
    const turnEnd = endEvents.find((event) => event.type === 'turn.end')
    expect(turnEnd).toMatchObject({
      type: 'turn.end',
      turn: 'prompt:msg-1',
      state: 'completed',
      outcome: 'success'
    })
    expect(endEvents.indexOf(warnings[0]!)).toBeLessThan(endEvents.indexOf(turnEnd!))

    const created = overlay.created()
    expect(
      created.some((row) => row.body.kind === 'message' && row.body.role === 'assistant')
    ).toBe(false)
    const statusRow = created.find(
      (row) =>
        row.body.kind === 'status' &&
        row.body.presentation === AGENT_SESSION_TURN_NOTICE_PRESENTATION
    )
    expect(statusRow?.body).toMatchObject({
      kind: 'status',
      tone: 'warning',
      presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION,
      text: acpEmptyReasoningTurnNoticeText('Antigravity')
    })

    // The warning notice renders as a warning line and stays outside the folded reasoning block.
    const block = {
      type: 'text' as const,
      text: acpEmptyReasoningTurnNoticeText('Antigravity'),
      tone: 'warning' as const,
      presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION
    }
    expect(nativeChatNoticeLook(block)).toEqual({ kind: 'line', tone: 'warning' })
    const foldRows = [
      nativeChatTurnFoldRow(
        {
          id: 'reasoning-1',
          role: 'reasoning',
          source: 'transcript',
          blocks: [{ type: 'text', text: 'Analyzing the question...' }],
          timestamp: 110
        },
        'turn-1',
        undefined
      ),
      nativeChatTurnFoldRow(
        {
          id: 'notice-1',
          role: 'system',
          source: 'transcript',
          blocks: [block],
          timestamp: 140
        },
        'turn-1',
        undefined
      )
    ]
    const fold = nativeChatTurnFold({
      rows: foldRows,
      settledTurnKeys: new Set(['turn-1']),
      expandedTurnKeys: new Set()
    })
    expect(fold.foldedRows.has(0)).toBe(true)
    expect(fold.foldedRows.has(1)).toBe(false)
  })

  it('emits the warning when reasoning completes with no agent_message_chunk at all or only provider retry notices', () => {
    const translator = new AcpTimelineTranslator({
      sessionId: SESSION_ID,
      dialect: ANTIGRAVITY_ACP_DIALECT,
      agentName: 'Antigravity'
    })

    translator.openPrompt('msg-omitted', 10)
    translator.notification('session/update', thought('Thinking through options...'), 20)
    const omittedEnd = translator.promptResult('msg-omitted', { stopReason: 'end_turn' }, 30)
    expect(emptyNotices(omittedEnd)).toHaveLength(1)

    translator.openPrompt('msg-retry', 40)
    translator.notification('session/update', thought('Retrying generation...'), 50)
    translator.notification('session/update', message('\n⚠ Model produced invalid output.\n'), 60)
    translator.notification('session/update', message('   \n\t '), 70)
    const retryEnd = translator.promptResult('msg-retry', { stopReason: 'end_turn' }, 80)
    expect(emptyNotices(retryEnd)).toHaveLength(1)
  })

  it('does not warn for normal replies, intentional NO_REPLY, tool-only, plan-only, or non-text replies', () => {
    const translator = new AcpTimelineTranslator({
      sessionId: SESSION_ID,
      dialect: ANTIGRAVITY_ACP_DIALECT,
      agentName: 'Antigravity'
    })

    // Normal reply preceded by whitespace chunk
    translator.openPrompt('msg-normal', 10)
    translator.notification('session/update', thought('Thinking...'), 11)
    translator.notification('session/update', message('\n'), 12)
    translator.notification('session/update', message('Here is the answer.'), 13)
    expect(
      emptyNotices(translator.promptResult('msg-normal', { stopReason: 'end_turn' }, 14))
    ).toEqual([])

    // Intentional bot quiet NO_REPLY
    translator.openPrompt('msg-quiet', 20)
    translator.notification('session/update', thought('Nothing to report.'), 21)
    translator.notification('session/update', message('NO_REPLY'), 22)
    expect(
      emptyNotices(translator.promptResult('msg-quiet', { stopReason: 'end_turn' }, 23))
    ).toEqual([])

    // Tool-call-only turn
    translator.openPrompt('msg-tool', 30)
    translator.notification('session/update', thought('Running command...'), 31)
    translator.notification(
      'session/update',
      {
        sessionId: SESSION_ID,
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'call-1',
          title: 'Run tests',
          kind: 'execute',
          status: 'in_progress'
        }
      },
      32
    )
    expect(
      emptyNotices(translator.promptResult('msg-tool', { stopReason: 'end_turn' }, 33))
    ).toEqual([])

    // Plan-only turn
    translator.openPrompt('msg-plan', 40)
    translator.notification('session/update', thought('Drafting plan...'), 41)
    translator.notification(
      'session/update',
      {
        sessionId: SESSION_ID,
        update: {
          sessionUpdate: 'plan',
          entries: [{ content: 'Step 1', priority: 'high', status: 'pending' }]
        }
      },
      42
    )
    expect(
      emptyNotices(translator.promptResult('msg-plan', { stopReason: 'end_turn' }, 43))
    ).toEqual([])

    // Non-text assistant content (image)
    translator.openPrompt('msg-image', 50)
    translator.notification('session/update', thought('Rendering image...'), 51)
    translator.notification(
      'session/update',
      {
        sessionId: SESSION_ID,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'image', data: 'AAAA', mimeType: 'image/png' }
        }
      },
      52
    )
    expect(
      emptyNotices(translator.promptResult('msg-image', { stopReason: 'end_turn' }, 53))
    ).toEqual([])
  })

  it('does not warn for cancelled, steered, failed, adopted, unprompted, or zero-reasoning turns', () => {
    const translator = new AcpTimelineTranslator({
      sessionId: SESSION_ID,
      dialect: ANTIGRAVITY_ACP_DIALECT,
      agentName: 'Antigravity'
    })

    // Cancelled turn
    translator.openPrompt('msg-cancelled', 10)
    translator.notification('session/update', thought('Thinking...'), 11)
    expect(
      emptyNotices(
        translator.promptResult('msg-cancelled', { stopReason: 'cancelled' }, 12, 'stop')
      )
    ).toEqual([])

    // Steered handoff (concurrent prompt steer ends the active turn with end_turn + nextTurn)
    translator.openPrompt('msg-steered', 20)
    translator.notification('session/update', thought('Thinking...'), 21)
    expect(
      emptyNotices(
        translator.promptResult(
          'msg-steered',
          { stopReason: 'end_turn' },
          22,
          undefined,
          'prompt:msg-next'
        )
      )
    ).toEqual([])

    // Failed turn (mid-turn provider failure notice)
    translator.openPrompt('msg-failed', 30)
    translator.notification('session/update', thought('Thinking...'), 31)
    translator.notification(
      'session/update',
      message('\n⚠ agent executor error: upstream failure\n'),
      32
    )
    expect(
      emptyNotices(translator.promptResult('msg-failed', { stopReason: 'end_turn' }, 33))
    ).toEqual([])

    // Adopted turn after restart (may have emitted tools/text before restart)
    translator.openPrompt('msg-adopted', 40, undefined, true)
    translator.notification('session/update', thought('Finishing up...'), 41)
    expect(
      emptyNotices(translator.promptResult('msg-adopted', { stopReason: 'end_turn' }, 42))
    ).toEqual([])

    // Unprompted agent turn
    translator.notification('session/update', thought('Background reflection...'), 50)
    expect(
      translator
        .endAgentTurn(51)
        .filter((event) => event.type === 'item.update' && event.item.startsWith('empty-reply:'))
    ).toEqual([])

    // Zero reasoning and zero output (e.g. handled no-op command)
    translator.openPrompt('msg-noop', 60)
    expect(
      emptyNotices(translator.promptResult('msg-noop', { stopReason: 'end_turn' }, 61))
    ).toEqual([])
  })
})
