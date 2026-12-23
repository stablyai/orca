import { describe, expect, it } from 'vitest'
import { KIMI_ACP_DIALECT } from '../acp-dialects/kimi-dialect'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AcpHistoryJournalOverlay } from '../history/acp-history-journal-overlay'
import { createProviderTimelineAssembler } from '../../native-chat/agent-session-timeline/provider-timeline-assembler'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { AcpTimelineTranslator } from './acp-timeline-translator'

const SESSION = 'session_kimi_bg_wakeup'

function createKimiHarness() {
  const overlay = new AcpHistoryJournalOverlay()
  const translator = new AcpTimelineTranslator({
    sessionId: SESSION,
    dialect: KIMI_ACP_DIALECT,
    numbersMessages: true
  })
  const assembler = createProviderTimelineAssembler({
    sink: overlay.sink,
    sessionId: 'chat-kimi-44155',
    agent: 'kimi',
    generation: 'gen-1',
    namespace: SESSION,
    schedule: () => () => {}
  })
  const apply = (events: readonly ProviderTimelineEvent[]) => {
    for (const event of events) {
      const result = assembler.apply(event)
      expect(result.admission.accepted).toBe(true)
      expect(result.dropped).toBeUndefined()
    }
  }
  const update = (body: Record<string, unknown>, at: number) =>
    apply(translator.notification('session/update', { sessionId: SESSION, update: body }, at))

  return { overlay, translator, assembler, apply, update }
}

describe('Kimi reactive wakeups (#44155)', () => {
  it('keeps background calls open at end_turn, ignores empty thoughts, and opens a turn for unprompted follow-up work', () => {
    const h = createKimiHarness()
    h.apply(h.translator.openPrompt('prompt-1', 1).events)
    h.update(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'bg-bash-1',
        name: 'Bash',
        kind: 'execute',
        status: 'in_progress',
        title: 'brew upgrade',
        rawInput: { command: 'brew upgrade', run_in_background: true }
      },
      2
    )
    h.update(
      {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'Started brew upgrade in the background.' }
      },
      3
    )
    h.apply(h.translator.promptResult('prompt-1', { stopReason: 'end_turn' }, 4))

    // Empty anonymous thought trailing end_turn must not mint a wake turn.
    h.update(
      {
        sessionUpdate: 'agent_thought_chunk',
        messageId: null,
        content: { type: 'text', text: '' }
      },
      5
    )
    expect(h.overlay.created().filter((item) => item.body.kind === 'turn')).toHaveLength(1)

    const bgCallAfterEnd = h.overlay
      .created()
      .find((item) => item.body.kind === 'tool-call' && item.body.callId === 'bg-bash-1')
    expect(bgCallAfterEnd?.body.kind === 'tool-call' ? bgCallAfterEnd.body.state : undefined).toBe(
      'completed'
    )
    const bgTaskAfterEnd = h.overlay
      .created()
      .flatMap((item) =>
        item.body.kind === 'message' && item.body.role === 'system' ? item.body.blocks : []
      )
      .find((block) => block.type === 'background-task')
    expect(bgTaskAfterEnd?.type === 'background-task' ? bgTaskAfterEnd.state : undefined).toBe(
      'working'
    )

    // Trailing status for the already-backgrounded call starts no wake turn.
    h.update(
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'bg-bash-1',
        status: 'completed',
        rawOutput: 'Command executed successfully.'
      },
      6
    )
    expect(h.overlay.created().filter((item) => item.body.kind === 'turn')).toHaveLength(1)

    // Unprompted background-task completion work starts a reactive wake turn instead of thread scope.
    h.update(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'followup-edit-1',
        name: 'Write',
        kind: 'edit',
        status: 'completed',
        title: 'Update daily-upgrades.md'
      },
      7
    )
    h.update(
      {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'Upgrade completed and SOP log updated.' }
      },
      8
    )

    h.assembler.dispose()

    const turns = h.overlay.created().filter((item) => item.body.kind === 'turn')
    expect(turns).toHaveLength(2)
    const [, wakeTurn] = turns
    expect(wakeTurn).toBeDefined()
    if (!wakeTurn) {
      throw new Error('expected wake turn')
    }
    const wakeTurnId = agentJournalItemKey(wakeTurn.identity)
    const followUpMessage = h.overlay
      .created()
      .find(
        (item) =>
          item.body.kind === 'message' &&
          item.body.role === 'assistant' &&
          item.body.blocks.some(
            (block) =>
              block.type === 'text' && block.text.includes('Upgrade completed and SOP log updated.')
          )
      )
    expect(followUpMessage?.turnScope).toEqual({ kind: 'turn', turnItemId: wakeTurnId })
    const followUpTool = h.overlay
      .created()
      .find((item) => item.body.kind === 'tool-call' && item.body.callId === 'followup-edit-1')
    expect(followUpTool?.turnScope).toEqual({ kind: 'turn', turnItemId: wakeTurnId })
  })
})
