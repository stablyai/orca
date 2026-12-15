import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { isAgentSessionReplyBoundaryFrame } from '../../../../shared/agent-session/journal/agent-session-reply-boundary'
import { keptClaudeTurn } from '../../relay/claude-kept-turn'
import { nativeChatUndrawnQuietAnswers } from '../../../../shared/native-chat/transcript/turns/native-chat-quiet-turns'
import { projectStructuredItemsToNativeChat } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { describe, expect, it } from 'vitest'
import { createClaudeJournalTranslator } from './claude-structured-journal-translation'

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

it.each(['answer', 'tool', 'quiet', 'streamed quiet', 'streamed answer', 'streamed tool'])(
  'seals only an unanswered root reply after %s',
  (mode) => {
    const items = new Map<string, AgentJournalRenderItem>()
    const create = () =>
      createClaudeJournalTranslator({
        sink: {
          appendItem(identity, body, options) {
            const itemId = agentJournalItemKey(identity)
            items.set(itemId, {
              itemId,
              body,
              revision: 1,
              sequence: items.size,
              observedAt: 1,
              turnScope: options?.turnScope
            })
          },
          appendTombstone() {},
          publish() {}
        }
      })
    let translator = create()
    const send = (uuid: string, fields: Record<string, unknown>) =>
      translator.handle({
        type: 'message',
        sessionId: 'orca',
        message: { uuid, session_id: 's', parent_tool_use_id: null, ...fields }
      })
    const assistant = (uuid: string, content: unknown[]) =>
      send(uuid, { type: 'assistant', message: { role: 'assistant', content } })
    const tool = { type: 'tool_use', name: 'Read', id: 'read', input: {} }
    if (mode.startsWith('streamed')) {
      const stream = (uuid: string, event: unknown) => send(uuid, { type: 'stream_event', event })
      stream('start', { type: 'message_start', message: { id: 'msg-a' } })
      stream('block', {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'text', text: '' }
      })
      for (const [i, text] of (mode === 'streamed quiet'
        ? ['NO', '_REPLY']
        : ['Ready']
      ).entries()) {
        stream(`d${i}`, {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text }
        })
      }
      if (mode === 'streamed tool') {
        stream('tool', { type: 'content_block_start', index: 1, content_block: tool })
      }
    } else {
      assistant('a1', [{ type: 'text', text: mode === 'quiet' ? 'NO_REPLY' : 'Ready' }])
      if (mode === 'tool') {
        assistant('t', [tool])
      }
      const kept = keptClaudeTurn([...items.values()], 's')
      if (kept?.kind !== 'turn') {
        throw new Error('missing kept turn')
      }
      translator.dispose()
      translator = create()
      translator.adoptKept({ ...kept, tools: [], backgroundTasks: [], subagentLaunches: new Map() })
    }
    send('peer', {
      type: 'user',
      isReplay: true,
      isSynthetic: true,
      origin: { kind: 'peer' },
      message: { role: 'user', content: 'Another Claude session sent a message' }
    })
    const rows = [...items.values()]
    expect(
      rows.some(
        ({ body }) => body.kind === 'status' && isAgentSessionReplyBoundaryFrame(body.providerFrame)
      )
    ).toBe(mode === 'answer' || mode === 'streamed answer')
    if (mode === 'quiet') {
      assistant('t', [tool])
      assistant('a2', [{ type: 'text', text: 'Done' }])
      const messages = projectStructuredItemsToNativeChat([...items.values()])
      const hidden = nativeChatUndrawnQuietAnswers(
        messages,
        messages.map(() => 'turn'),
        { working: () => false, automationTurns: new Set(), actingTurns: new Set() }
      )
      expect(hidden.has(messages.findIndex((m) => m.id === 'claude:s:a1'))).toBe(true)
    }
    translator.dispose()
  }
)
