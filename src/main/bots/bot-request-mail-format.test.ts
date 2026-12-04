// The receiving chat shows a question or handoff without Orca's notes only when the mail matches
// Orca's format exactly; these pin that format to what Orca delivers.
import { describe, expect, it } from 'vitest'
import type { MessageRow } from '../runtime/orchestration/db/orchestration-records'
import { formatMessageBannerWithContent } from '../runtime/orchestration/mailbox/formatting/message-formatting'
import {
  BOT_REQUEST_FIXTURE_CHAT,
  BOT_REQUEST_FIXTURE_SENDER,
  botRequestMailFixture
} from '../../shared/agent-session/bot-request-mail.test-fixture'
import {
  BOT_REQUEST_MAIL_KINDS,
  BOT_REQUEST_MAIL_NOTE_KEYS,
  botRequestMail
} from '../../shared/agent-session/view/messages/bot-request-mail'
import { botRequestPayload, botRequestView, type BotRequestRecord } from './bot-request-view'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import '../runtime/orchestration/db/contract-constants'
import { structuredMailMessage } from '../runtime/orchestration/mailbox/structured-mail/structured-mail-source'
import type { ChatMailPlace } from '../../shared/connectors/external-conversation-link'

const ID = 'msg_bot_request'

function record(purpose: 'question' | 'handoff', more: Partial<BotRequestRecord> = {}) {
  return {
    fromBotId: 'bot_captain',
    fromBotName: 'Release Captain',
    toBotId: 'bot_reviewer',
    toBotName: 'Docs Reviewer',
    purpose,
    depth: 1,
    askers: [{ kind: 'owner' }],
    request: null,
    conversation: null,
    ...more
  } satisfies BotRequestRecord
}

function row(purpose: 'question' | 'handoff', body: string): MessageRow {
  return {
    id: ID,
    run_id: 'run_unbound',
    delivery_contract: 'current_delivery',
    from_handle: BOT_REQUEST_FIXTURE_SENDER,
    to_handle: `orca_session_id:${BOT_REQUEST_FIXTURE_CHAT}`,
    subject: 'Is the 2.14 install page ready to publish?',
    body,
    type: purpose,
    priority: 'normal',
    thread_id: null,
    payload: botRequestPayload(record(purpose), ID, BOT_REQUEST_FIXTURE_SENDER),
    read: 0,
    sequence: 1,
    created_at: '2026-12-04T00:00:00.000Z',
    delivered_at: null,
    sender_pane_key: null,
    whole_offer_operation_id: null
  }
}

describe('bot request mail format', () => {
  it('delivers a question and a handoff, with a body or a subject alone, exactly as the chat reads them', () => {
    for (const [purpose, body] of [
      ['question', 'Check the Linux tarball steps against the new layout.'],
      ['handoff', 'Check the Linux tarball steps against the new layout.'],
      ['question', '']
    ] as const) {
      const fixture = botRequestMailFixture({ purpose, body })
      const orchestration = fixture.from.orchestration
      const formatted = formatMessageBannerWithContent(row(purpose, body))
      expect(fixture.blocks[0]).toEqual({ type: 'text', text: formatted.text })
      expect(
        orchestration?.message === 'mail-notice' ? orchestration.messages[0]?.content : null
      ).toEqual(formatted.content)
      expect(botRequestMail(fixture.blocks, fixture.from)?.purpose).toBe(purpose)
    }
  })

  it('writes only the notes the chat expects, with the kind it reads', () => {
    const records = [
      record('question'),
      record('handoff'),
      record('question', { fromWorker: true }),
      record('handoff', {
        origin: { source: 'slack', event: 'message', actor: 'Dana', place: '#eng' },
        originPlace: {
          source: 'slack',
          placeId: 'C1',
          url: 'https://example.slack.com/archives/C1/p1'
        }
      }),
      record('handoff', {
        askers: [
          {
            kind: 'person',
            source: 'slack',
            userId: 'U1',
            workspaceId: 'T1',
            role: null,
            placeKind: 'public_channel'
          }
        ],
        conversation: { source: 'slack', externalId: 'T1:C1:1700000000.000100:B1' }
      })
    ]
    for (const request of records) {
      const view = botRequestView(request, ID, BOT_REQUEST_FIXTURE_SENDER)
      expect(Object.keys(view).every((key) => BOT_REQUEST_MAIL_NOTE_KEYS.includes(key))).toBe(true)
      expect(view.kind).toBe(BOT_REQUEST_MAIL_KINDS[request.purpose])
      expect(view.answer).toContain(`orchestration reply --id ${ID} --body `)
    }
  })

  it('reads the mail exactly as Orca delivers it to the chat, with each note Orca adds', () => {
    const place = 'the Slack thread in #docs'
    const chat = `orca_session_id:${BOT_REQUEST_FIXTURE_CHAT}`
    // A Run's coordinator reads mail through the Run's mailbox.
    const run = 'run:run_docs'
    for (const [purpose, delivered, conversation, mailbox] of [
      ['question', 'rule', null, chat],
      ['handoff', 'answers-there', { place, answersThere: true }, chat],
      ['question', 'rule-and-stays', { place, answersThere: false }, chat],
      ['question', 'rule', null, run],
      ['handoff', 'answers-there', { place, answersThere: true }, run]
    ] as const satisfies readonly (readonly [
      'question' | 'handoff',
      'rule' | 'answers-there' | 'rule-and-stays',
      ChatMailPlace | null,
      string
    ])[]) {
      const db = new OrchestrationDb(':memory:')
      try {
        const fixture = botRequestMailFixture({ purpose, delivered, mailbox })
        const message = db.insertMessage({
          id: ID,
          from: BOT_REQUEST_FIXTURE_SENDER,
          to: mailbox,
          subject: 'Is the 2.14 install page ready to publish?',
          body: 'Check the Linux tarball steps against the new layout.',
          type: purpose,
          payload: botRequestPayload(record(purpose), ID, BOT_REQUEST_FIXTURE_SENDER),
          orcaAuthored: 'bot-request'
        })
        const { body } = structuredMailMessage({
          db,
          mailboxHandle: mailbox,
          dispatchId: null,
          message,
          cliCommand: 'orca',
          senderSnapshot: () => ({ name: 'Release Captain', agent: null }),
          followUp: undefined,
          sessionId: BOT_REQUEST_FIXTURE_CHAT,
          conversationPlace: () => conversation
        })
        expect(body.blocks).toEqual(fixture.blocks)
        expect(botRequestMail(body.blocks, body.from)).toEqual({
          purpose,
          messageId: ID,
          mailbox,
          text: 'Is the 2.14 install page ready to publish?\n\nCheck the Linux tarball steps against the new layout.'
        })
      } finally {
        db.close()
      }
    }
  })
})
