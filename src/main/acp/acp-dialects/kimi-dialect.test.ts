import { describe, expect, it } from 'vitest'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'
import { KIMI_ACP_DIALECT } from './kimi-dialect'

const SESSION = 'session_kimi'

describe('KIMI_ACP_DIALECT wake turns', () => {
  it('opens a wake turn only for real output after a prompt or /compact ends', () => {
    const translator = new AcpTimelineTranslator({ sessionId: SESSION, dialect: KIMI_ACP_DIALECT })
    const notify = (update: Record<string, unknown>, at: number) =>
      translator.notification('session/update', { sessionId: SESSION, update }, at)
    const opens = (update: Record<string, unknown>, at: number) =>
      notify(update, at).some((event) => event.type === 'turn.open')
    const text = (value: string) => ({ type: 'text', text: value })

    translator.openPrompt('compact-1', 100, 'compact:1')
    notify({ sessionUpdate: 'agent_message_chunk', content: text('Compaction started.') }, 110)
    translator.promptResult('compact-1', { stopReason: 'end_turn' }, 120)

    expect(opens({ sessionUpdate: 'agent_thought_chunk', content: text('') }, 130)).toBe(false)
    expect(opens({ sessionUpdate: 'usage_update', used: 500, size: 100_000 }, 140)).toBe(false)
    const report =
      'Compaction completed.\n- Messages compacted: 4\n- Tokens before: 9\n- Tokens after: 2'
    expect(notify({ sessionUpdate: 'agent_message_chunk', content: text(report) }, 150)).toEqual([])
    expect(translator.agentTurnCalls()).toBeNull()

    expect(opens({ sessionUpdate: 'agent_message_chunk', content: text('Continuing.') }, 160)).toBe(
      true
    )
  })
})
