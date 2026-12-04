import type { NativeChatMessage } from '../native-chat/native-chat-types'
import type { AgentMessageSource } from './journal/agent-session-message-source'
import { parseOrcaSessionAddress } from './identity/orca-session-address'
import { AGENT_STATUS_RULE } from '../orchestration/mailbox/agent-status-rule'
import {
  BOT_REQUEST_MAIL_KINDS,
  type BotRequestMailPurpose
} from './view/messages/bot-request-mail'

export const BOT_REQUEST_FIXTURE_SENDER = 'orca_session_id:22222222-2222-4222-8222-222222222222'
export const BOT_REQUEST_FIXTURE_CHAT = '11111111-1111-4111-8111-111111111111'

/** A bot request's mail as Orca delivers it into the receiving bot's chat (synthetic names). A
 *  main-process test checks these bytes against Orca's own formatting, so the two never drift. */
export function botRequestMailFixture({
  purpose = 'question',
  messageId = 'msg_bot_request',
  subject = 'Is the 2.14 install page ready to publish?',
  body = 'Check the Linux tarball steps against the new layout.',
  notes,
  delivered,
  mailbox = `orca_session_id:${BOT_REQUEST_FIXTURE_CHAT}`
}: {
  purpose?: BotRequestMailPurpose | 'status'
  messageId?: string
  subject?: string
  body?: string
  /** Replaces Orca's notes, for mail that doesn't match them. */
  notes?: string
  /** What Orca adds below the mail as it delivers it to a chat: its agent-mail rule, where the
   *  chat's answer goes (a Slack thread here), or both. */
  delivered?: 'rule' | 'answers-there' | 'rule-and-stays'
  /** The mailbox Orca delivered it from: this chat's own by default, or a Run's. */
  mailbox?: string
} = {}): NativeChatMessage & { from: AgentMessageSource } {
  const sender = 'Release Captain'
  const reply = `orca orchestration reply --id ${messageId} --body "<your answer>"`
  const view =
    purpose === 'status'
      ? {
          from: sender,
          for: 'your owner',
          kind: 'status: for your information; there is no job to take and nothing to answer',
          next: 'Use it in your own work if it bears on it. If it needs nothing from you, stay silent with [quiet].'
        }
      : {
          from: sender,
          for: 'your owner',
          kind: BOT_REQUEST_MAIL_KINDS[purpose],
          answer: reply,
          answerAppears:
            purpose === 'question'
              ? `${sender}'s conversation, waking it to finish the job`
              : `${sender}'s conversation, where your owner reads it`
        }
  const payload = notes ?? JSON.stringify({ botRequest: view })
  const header = `──── From: ${BOT_REQUEST_FIXTURE_SENDER.toUpperCase()} (${BOT_REQUEST_FIXTURE_SENDER}) (${purpose}) ────`
  // Orca writes no body line for a subject alone.
  const lines = [header, `Subject: ${subject}`, ...(body ? [body] : []), `[Payload: ${payload}]`]
  const subjectStart = header.length + 1 + 'Subject: '.length
  const bodyStart = subjectStart + subject.length + 1
  const payloadStart = (body ? bodyStart + body.length + 1 : bodyStart) + '[Payload: '.length
  const rule = `[Agent mail. ${AGENT_STATUS_RULE}]`
  const place = 'the Slack thread in #docs'
  const note =
    delivered === 'rule'
      ? rule
      : delivered === 'answers-there'
        ? `[Orca: your final message and \`orca bot reply\` (with any files) go to ${place}.]`
        : delivered === 'rule-and-stays'
          ? `${rule}\n[Orca: this mail did not come from ${place}, so your final message stays in Orca.]`
          : null
  const text = [
    ...lines,
    // A Run's or Dispatch's mailbox names no `--from`; the reply goes from it on its own.
    `[Reply: orca orchestration reply --id ${messageId}${/^(?:run|dispatch):/.test(mailbox) ? '' : ` --from ${mailbox}`} --body "..."]`,
    '─'.repeat(60),
    ...(note ? ['', note] : [])
  ].join('\n')
  return {
    id: messageId,
    role: 'user',
    source: 'transcript',
    timestamp: 1_800_000_000_000,
    blocks: [{ type: 'text', text }],
    from: {
      kind: 'agent',
      senders: [
        {
          name: sender,
          bot: true,
          party: {
            address: BOT_REQUEST_FIXTURE_SENDER,
            terminalHandle: null,
            orcaSessionId: parseOrcaSessionAddress(BOT_REQUEST_FIXTURE_SENDER)
          }
        }
      ],
      orchestration: {
        message: 'mail-notice',
        mailbox,
        dispatchId: null,
        messages: [
          {
            messageId,
            runId: 'run_unbound',
            from: BOT_REQUEST_FIXTURE_SENDER,
            content: {
              subject: [subjectStart, subjectStart + subject.length],
              ...(body ? { body: [bodyStart, bodyStart + body.length] as const } : {}),
              payload: [payloadStart, payloadStart + payload.length]
            }
          }
        ]
      }
    }
  }
}
