import { describe, expect, it } from 'vitest'
import { formatMessageBannerWithContent } from '../formatting/message-formatting'
import { structuredMailWasDeliveredWhole } from './structured-mail-whole'
import type { MessageRow } from '../../db/orchestration-records'
import type { OrchestrationMailContent } from '#shared/agent-session/journal/agent-session-message-source'
import { agentMessageDisplayText } from '#shared/agent-session/view/messages/agent-message-display-text'

const coloured = '\u001b[32mpassed\u001b[0m\r50%\f done\u0085'

function message(values: Partial<MessageRow>): MessageRow {
  return {
    id: 'msg_1',
    run_id: 'run_1',
    from_handle: 'term_worker',
    to_handle: 'run:run_1',
    subject: 'Review complete',
    body: 'The result is ready.',
    type: 'question',
    priority: 'normal',
    payload: null,
    thread_id: null,
    read: 0,
    sequence: 1,
    created_at: '2026-11-03T12:00:00Z',
    delivered_at: null,
    sender_pane_key: null,
    whole_offer_operation_id: null,
    ...values
  }
}

function card(row: MessageRow, text: string, content: OrchestrationMailContent) {
  return {
    kind: 'message' as const,
    role: 'user' as const,
    blocks: [{ type: 'text' as const, text }],
    from: {
      kind: 'agent' as const,
      senders: [],
      orchestration: {
        message: 'mail-notice' as const,
        mailbox: row.to_handle,
        dispatchId: null,
        messages: [{ messageId: row.id, runId: row.run_id, from: row.from_handle, content }]
      }
    }
  }
}

function pushedCard(row: MessageRow) {
  const { text, content } = formatMessageBannerWithContent(row)
  return { body: card(row, text, content), text, content }
}

function isWhole(row: MessageRow, body: ReturnType<typeof card>): boolean {
  return structuredMailWasDeliveredWhole(
    {
      message_id: row.id,
      mailbox_handle: row.to_handle,
      session_id: 'session',
      operation_id: 'operation',
      minted_at_ms: 0
    },
    row,
    { epoch: 'epoch-1', state: { kind: 'accepted' }, withdrawal: 'unknown', body }
  )
}

/** A card from before control characters were written out: the stored values, with their places. */
function earlierCard(row: MessageRow) {
  const fields = [row.subject, row.body, row.payload ?? '']
  const ranges = fields.map((value, index): [number, number] => {
    const start = fields.slice(0, index).reduce((length, field) => length + field.length + 1, 0)
    return [start, start + value.length]
  })
  return card(row, fields.join('\n'), {
    subject: ranges[0]!,
    body: ranges[1]!,
    payload: ranges[2]!
  })
}

describe('mail with control characters counts as delivered whole', () => {
  const stored = message({ subject: coloured, body: coloured, payload: coloured })

  it('accepts the form pushed to the agent', () => {
    expect(isWhole(stored, pushedCard(stored).body)).toBe(true)
  })

  it('still accepts a card that holds the values as stored', () => {
    expect(isWhole(stored, earlierCard(stored))).toBe(true)
  })

  it.each([
    { sent: 'cut short', body: coloured.slice(0, -1) },
    { sent: 'changed', body: coloured.replace('passed', 'failed') },
    { sent: 'with the characters dropped', body: 'passed50% done' }
  ])('does not accept a body $sent', ({ body }) => {
    expect(isWhole(stored, pushedCard({ ...stored, body }).body)).toBe(false)
  })

  it('keeps a JSON payload readable, in the text and on the chat card', () => {
    const request = { botRequest: {}, senderPayload: 'a\u007fb\u009bc' }
    const row = message({ payload: JSON.stringify(request) })
    const { body, text, content } = pushedCard(row)
    const [start, end] = content.payload!
    expect(JSON.parse(text.slice(start, end))).toEqual(request)
    expect(text).not.toContain('\u007f')
    expect(agentMessageDisplayText(body.blocks, body.from)).toContain(request.senderPayload)
    expect(isWhole(row, body)).toBe(true)
  })

  it('keeps a JSON payload laid out with carriage returns readable', () => {
    const row = message({ payload: '{\r"a":1\r}' })
    const { body, text, content } = pushedCard(row)
    const [start, end] = content.payload!
    expect(JSON.parse(text.slice(start, end))).toEqual({ a: 1 })
    expect(isWhole(row, body)).toBe(true)
  })

  it('writes out a payload that is not JSON', () => {
    const { text } = pushedCard(message({ payload: 'not json \u007f\u001b' }))
    expect(text).toContain('[Payload: not json \\x7f\\x1b]')
  })
})
