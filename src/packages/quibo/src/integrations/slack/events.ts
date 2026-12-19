import { z } from 'zod'

export type SlackInbound =
  | { type: 'challenge'; challenge: string }
  | { type: 'command'; command: string; args: string[]; userId: string; channelId: string }
  | {
      type: 'thread-reply'
      eventId: string
      userId: string
      channelId: string
      threadTs: string
      text: string
    }
  | {
      type: 'decision'
      decision: 'approve' | 'reject'
      ticketId: string
      userId: string
      channelId: string
    }
  | { type: 'ignored' }

const challengeSchema = z.object({ type: z.literal('url_verification'), challenge: z.string() })

const threadReplySchema = z.object({
  type: z.literal('event_callback'),
  event_id: z.string(),
  event: z.object({
    type: z.literal('message'),
    // Edits, joins and bot posts carry one of these; relaying a bot post would loop.
    subtype: z.undefined().optional(),
    bot_id: z.undefined().optional(),
    user: z.string(),
    channel: z.string(),
    thread_ts: z.string(),
    ts: z.string(),
    text: z.string().min(1)
  })
})

const decisionSchema = z.object({
  type: z.literal('block_actions'),
  user: z.object({ id: z.string() }),
  channel: z.object({ id: z.string() }),
  actions: z
    .array(
      z.object({
        action_id: z.enum(['quibo_approve', 'quibo_reject']),
        value: z.string().min(1)
      })
    )
    .length(1)
})

/** A parsed Events API or interactivity JSON payload. */
export function parseSlackPayload(payload: unknown): SlackInbound {
  const challenge = challengeSchema.safeParse(payload)
  if (challenge.success) {
    return { type: 'challenge', challenge: challenge.data.challenge }
  }
  const reply = threadReplySchema.safeParse(payload)
  if (reply.success) {
    const { event, event_id: eventId } = reply.data
    // A thread's parent has its own ts as thread_ts.
    if (event.thread_ts !== event.ts) {
      return {
        type: 'thread-reply',
        eventId,
        userId: event.user,
        channelId: event.channel,
        threadTs: event.thread_ts,
        text: decodeSlackText(event.text)
      }
    }
  }
  const decision = decisionSchema.safeParse(payload)
  if (decision.success) {
    const { actions, user, channel } = decision.data
    return {
      type: 'decision',
      decision: actions[0].action_id === 'quibo_approve' ? 'approve' : 'reject',
      ticketId: actions[0].value,
      userId: user.id,
      channelId: channel.id
    }
  }
  return { type: 'ignored' }
}

/** A slash command arrives form-encoded, not as JSON. */
export function parseSlackCommand(body: string): SlackInbound {
  const form = new URLSearchParams(body)
  const command = form.get('command')
  const userId = form.get('user_id')
  const channelId = form.get('channel_id')
  if (!command || !userId || !channelId) {
    return { type: 'ignored' }
  }
  const args = decodeSlackText(form.get('text') ?? '')
    .split(/\s+/)
    .filter(Boolean)
  return { type: 'command', command, args, userId, channelId }
}

function decodeSlackText(text: string): string {
  return text.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')
}
