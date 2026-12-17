import type { WeComReplyDrainerDeps } from './wecom-reply-drainer'
import type { WeComReplyBinding } from './wecom-state-codec'
// Outbound frames for WeCom: the placeholder that meets the reply window, and the answer itself.
import type { WeComReplyBody } from './wecom-ws-types'

/** Shown while the turn runs; the platform wants a reply within 5 seconds of the callback. */
export const WECOM_PLACEHOLDER_TEXT = 'Working on it…'
/** A stream must be finished within 10 minutes of its first frame; leave a minute of margin. */
export const WECOM_STREAM_FINISH_DEADLINE_MS = 9 * 60 * 1_000
/** The platform caps a message at 20480 bytes of UTF-8. */
export const WECOM_REPLY_MAX_BYTES = 20_480

export type WeComPost = (bot: string, chat: string, text: string) => Promise<void>
export type WeComReplySender = (
  wecomBotId: string,
  reqId: string,
  body: WeComReplyBody
) => Promise<void>

/** Keeps an answer inside the platform's byte cap without splitting a character. */
export function capWeComReplyText(text: string): string {
  if (Buffer.byteLength(text, 'utf8') <= WECOM_REPLY_MAX_BYTES) {
    return text
  }
  // Count whole code points, so an emoji is never cut into half a surrogate pair.
  let bytes = 0
  let cut = ''
  for (const character of text) {
    const size = Buffer.byteLength(character, 'utf8')
    if (bytes + size > WECOM_REPLY_MAX_BYTES - 3) {
      break
    }
    cut += character
    bytes += size
  }
  return `${cut}…`
}

export function weComStreamId(deliveryId: string): string {
  return `orca-${deliveryId}`
}

/** Opens the stream that carries this message's answer, so the platform sees a reply in time. */
export async function openWeComReplyWindow(
  send: WeComReplySender,
  params: { wecomBotId: string; reqId: string; deliveryId: string; now: number }
): Promise<{ streamId: string; accepted: boolean }> {
  const streamId = weComStreamId(params.deliveryId)
  try {
    await send(params.wecomBotId, params.reqId, {
      msgtype: 'stream',
      stream: { id: streamId, finish: false, content: WECOM_PLACEHOLDER_TEXT }
    })
    return { streamId, accepted: true }
  } catch (error: unknown) {
    // A refused placeholder still leaves the answer possible: a plain markdown reply on the same req_id.
    console.warn('[wecom] placeholder reply refused; the answer will be a message', {
      wecomBotId: params.wecomBotId,
      reason: error instanceof Error ? error.message : 'unknown'
    })
    return { streamId, accepted: false }
  }
}

/** How long a delivery waits for a receipt that is still on its way; never unbounded. */
export const WECOM_PLACEHOLDER_WAIT_MS = 1_000

/**
 * Waits at most `budgetMs` for `receipt`: true/false when the platform answered, undefined when it
 * has not said anything yet. The frame is already out, so this only decides how to finish it.
 */
export async function withinPlaceholderBudget(
  receipt: Promise<boolean>,
  budgetMs: number
): Promise<boolean | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const expiry = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), budgetMs)
    timer.unref?.()
  })
  try {
    return await Promise.race([receipt, expiry])
  } finally {
    if (timer) {
      clearTimeout(timer)
    }
  }
}

/** Sends an answer into the callback it belongs to, preferring the stream it already opened. */
export async function sendWeComAnswer(
  send: WeComReplySender,
  params: {
    wecomBotId: string
    reqId: string
    text: string
    stream?: { id: string; startedAt: number; accepted: boolean }
    now: number
  }
): Promise<void> {
  const content = capWeComReplyText(params.text)
  const stream = params.stream
  if (stream?.accepted && params.now - stream.startedAt < WECOM_STREAM_FINISH_DEADLINE_MS) {
    await send(params.wecomBotId, params.reqId, {
      msgtype: 'stream',
      stream: { id: stream.id, finish: true, content }
    })
    return
  }
  await send(params.wecomBotId, params.reqId, { msgtype: 'markdown', markdown: { content } })
}

export function checkReplyAccess(
  deps: Pick<WeComReplyDrainerDeps, 'authorizeReply' | 'stateStore'>,
  externalId: string,
  ids: readonly string[]
): void {
  if (!deps.authorizeReply) {
    return
  }
  for (const id of ids) {
    const entry = deps.stateStore.getReplyBinding(externalId, id)
    const permission = entry && deps.authorizeReply(entry)
    if (permission === 'defer') {
      throw new Error('wecom_reply_deferred')
    }
    if (!permission) {
      throw new Error('wecom_access_revoked')
    }
  }
}

export async function sendBoundPart(
  deps: { send: WeComReplySender; post?: WeComPost },
  binding: WeComReplyBinding,
  conversationId: string,
  content: string,
  index: number,
  accepted: boolean | undefined,
  now: number
): Promise<void> {
  const { wecomBotId } = binding
  if (index > 0) {
    if (!deps.post) {
      throw new Error('wecom_not_connected')
    }
    return deps.post(wecomBotId, conversationId, content)
  }
  await sendWeComAnswer(deps.send, {
    wecomBotId,
    reqId: binding.reqId,
    text: content,
    ...(binding.streamId && binding.streamStartedAt !== undefined
      ? {
          stream: {
            id: binding.streamId,
            startedAt: binding.streamStartedAt,
            // The receipt decides; without one, what the binding remembered decides.
            accepted: accepted ?? binding.placeholderAccepted === true
          }
        }
      : {}),
    now
  })
}
