import { describe, expect, it } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentMessageTranscriptText } from '../../../../../shared/agent-session/view/messages/agent-message-display-text'
import { boundedFrameItem, BOUNDED_FRAME_ROW_BYTES } from './agent-session-bounded-frame-item'
import { measureHistoryItem } from './agent-session-history-page-bounds'

describe('boundedFrameItem orchestration mail payloads', () => {
  it('strips an oversized internal payload whose identifying key sits at the end before cutting', () => {
    const payload = JSON.stringify({
      padding: 'p'.repeat(BOUNDED_FRAME_ROW_BYTES),
      taskId: 'task_1',
      dispatchId: 'disp_1'
    })
    const subjectText = 'Build complete'
    const bodyText = 'All checks passed.'
    const text = [
      '──── From: TERM_WORKER (term_worker) (worker_done) ────',
      `Subject: ${subjectText}`,
      bodyText,
      `[Payload: ${payload}]`,
      "[Reply: orca orchestration reply --id msg_1 --body '...']",
      '─'.repeat(60),
      '',
      '[Agent mail. Report progress only if needed.]',
      '[Orca: your final message stays in Orca.]'
    ].join('\n')
    const range = (value: string): readonly [number, number] => {
      const start = text.indexOf(value)
      return [start, start + value.length]
    }
    const item = {
      itemId: 'item-mail-1',
      sequence: 1,
      revision: 1,
      observedAt: 1,
      turnScope: AGENT_JOURNAL_THREAD_SCOPE,
      body: {
        kind: 'message' as const,
        role: 'user' as const,
        blocks: [{ type: 'text' as const, text }],
        from: {
          kind: 'agent' as const,
          senders: [],
          orchestration: {
            message: 'mail-notice' as const,
            mailbox: 'orca_session_id:11111111-1111-4111-8111-111111111111',
            dispatchId: null,
            messages: [
              {
                messageId: 'msg_1',
                runId: 'run_1',
                from: 'term_worker',
                content: {
                  subject: range(subjectText),
                  body: range(bodyText),
                  payload: range(payload)
                }
              }
            ]
          }
        }
      }
    }

    const bounded = boundedFrameItem(measureHistoryItem(item))
    expect(bounded.bytes).toBeLessThanOrEqual(BOUNDED_FRAME_ROW_BYTES)
    expect(bounded.item.shortened).toBe(true)
    if (bounded.item.body.kind !== 'message') {
      throw new Error('expected message body')
    }
    const wireText =
      bounded.item.body.blocks[0]?.type === 'text' ? bounded.item.body.blocks[0].text : ''
    expect(wireText).not.toContain('padding')
    expect(wireText).not.toContain('taskId')
    expect(wireText).not.toContain('[Agent mail.')
    expect(wireText).not.toContain('[Orca:')
    expect(agentMessageTranscriptText(bounded.item.body.blocks, bounded.item.body.from, true)).toBe(
      'Build complete\n\nAll checks passed.\n\n…'
    )
  })
})
