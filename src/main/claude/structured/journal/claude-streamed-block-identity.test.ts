import { expect, it } from 'vitest'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { createClaudeJournalTranslator } from './claude-structured-journal-translation'

const session = '584ed236-4030-4c59-b465-5c6c16668b6d'

// A gateway that answers every message with one id, `msg_gemini`.
const gatewayReply = (
  ids: { start: string; block: string; end: string },
  block: { type: 'text'; text: string } | { type: 'thinking'; thinking: string }
) => {
  const frame = (fields: Record<string, unknown>, uuid: string) => ({
    ...fields,
    session_id: session,
    parent_tool_use_id: null,
    uuid
  })
  const delta =
    block.type === 'text'
      ? { type: 'text_delta', text: block.text }
      : { type: 'thinking_delta', thinking: block.thinking }
  const message = { id: 'msg_gemini', type: 'message', role: 'assistant' }
  return [
    frame(
      {
        type: 'stream_event',
        event: { type: 'message_start', message: { ...message, content: [] } }
      },
      ids.start
    ),
    frame(
      {
        type: 'stream_event',
        event: {
          type: 'content_block_start',
          index: 0,
          content_block: { ...block, [block.type]: '' }
        }
      },
      ids.block
    ),
    frame(
      { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta } },
      `${ids.block}-delta`
    ),
    frame({ type: 'assistant', message: { ...message, content: [block] } }, ids.end),
    frame(
      { type: 'stream_event', event: { type: 'content_block_stop', index: 0 } },
      `${ids.block}-stop`
    ),
    frame({ type: 'stream_event', event: { type: 'message_stop' } }, `${ids.end}-stop`)
  ]
}

const recordingJournal = () => {
  const rows = new Map<string, AgentJournalMessageItem>()
  const retired = new Set<string>()
  const journal = createClaudeJournalTranslator({
    sink: {
      appendItem: (identity, body) => {
        if (body.kind === 'message') {
          rows.set(agentJournalItemKey(identity), body)
        }
      },
      appendTombstone: (identity) => {
        retired.add(agentJournalItemKey(identity))
      },
      publish: () => {}
    }
  })
  const play = (messages: Record<string, unknown>[]) => {
    for (const message of messages) {
      journal.handle({ type: 'message', sessionId: 'orca', observedAt: 1_000, message })
    }
  }
  const shown = () => [...rows].filter(([key]) => !retired.has(key))
  return { play, shown, retired }
}
const claudeRow = (uuid: string) =>
  agentJournalItemKey({ provider: 'claude', sessionId: session, uuid })

it('keeps each reply of a gateway that reuses message ids on a row of its own', () => {
  const { play, shown, retired } = recordingJournal()
  play([
    ...gatewayReply(
      { start: 'start-1', block: 'block-1', end: 'final-1' },
      { type: 'text', text: 'First reply.' }
    ),
    ...gatewayReply(
      { start: 'start-2', block: 'block-2', end: 'final-2' },
      { type: 'text', text: 'Second reply.' }
    )
  ])
  // The first message under the id is still its own source block; the second opens it again.
  expect(shown()).toEqual([
    [
      claudeRow('block:msg_gemini:0'),
      expect.objectContaining({ blocks: [{ type: 'text', text: 'First reply.' }] })
    ],
    [
      claudeRow('final-2'),
      expect.objectContaining({ blocks: [{ type: 'text', text: 'Second reply.' }] })
    ]
  ])
  // The row the second reply streamed under is retired, so it does not show twice.
  expect(retired).toEqual(new Set([claudeRow('block-2')]))
})
