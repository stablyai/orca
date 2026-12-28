import { randomUUID } from 'node:crypto'
import { delayUnlessAborted } from '#shared/concurrency/abort-aware-delay'
import { parsePluginConversation } from '#shared/connectors/plugin-chat-accounts'
import type {
  ChatMessageAt,
  ChatOutgoing,
  ChatSendResult
} from '#shared/plugins/workers/plugin-chat-protocol'
import type {
  OutboundFileItem,
  OutboundFileSendResult
} from '../../local-connectors/outbound-files'

/** No file of a reply starts later, so that all end within the ten minutes of `orca bot reply`. */
const START_MS = 7 * 60_000

/** What became of an answer, and where it went. */
export type ChatAppAnswerEnd = {
  kind: 'sent' | 'unknown' | 'refused'
  text?: string
  thread?: string
  alone?: true
}

/** Not one that would only open under the post: there the rest would be out of sight. */
export const threadAround = ({
  id,
  thread
}: {
  id?: string
  thread?: string
}): string | undefined => (thread === id ? undefined : thread)

/** Where a post of ours is, for a change of it. */
export function postAt(
  externalId: string,
  message: string,
  said: { thread?: string; sentTo?: string }
): ChatMessageAt {
  const thread = threadAround({ id: message, thread: said.thread }) ?? said.sentTo
  const { chat } = parsePluginConversation(externalId)
  return { chat, message, ...(thread ? { thread } : {}) }
}

/** Where a post with buttons went; without `message` while the app has not named it. */
export type PressedPlace = Partial<ChatMessageAt> & { chat: string }

/** False when a press names another place than the one the button went to. */
export function isPressedAt(sent: PressedPlace, { chat, message, thread }: ChatMessageAt): boolean {
  const inThread = threadAround({ id: message, thread })
  return (
    sent.chat === chat &&
    (sent.message ?? message) === message &&
    (!inThread || !sent.thread || sent.thread === inThread)
  )
}

/** The conversation the files go to. */
export type ChatAppFilePlace = {
  isOpen: () => boolean
  isPaused: () => boolean
  /** Resolves once no answer can go out there for now, at the latest after `ms`. */
  answered: (ms: number) => Promise<void>
  /** Null when it did not go. */
  send: (
    post: Pick<ChatOutgoing, 'id' | 'text' | 'files'>,
    options: { thread?: string; alone?: true; before: () => Promise<boolean> }
  ) => Promise<(ChatSendResult & { alone?: true }) | null>
}

/** Each in a post of its own, after the words that wait for this chat. `endOf`: of the words that
 *  the files belong to, if there are any. */
export async function sendChatAppFiles(
  place: ChatAppFilePlace,
  files: readonly OutboundFileItem[],
  now: () => number,
  endOf?: () => ChatAppAnswerEnd | undefined
): Promise<OutboundFileSendResult> {
  const until = now() + START_MS
  await place.answered(START_MS)
  const end: ChatAppAnswerEnd | undefined = endOf ? endOf() : { kind: 'sent' }
  if (end?.kind === 'refused') {
    return { sent: 0, failed: 'words_refused', failedDetail: end.text }
  }
  if (end?.kind === 'unknown') {
    return { sent: 0, failed: 'words_unknown' }
  }
  if (!end || place.isPaused()) {
    return { sent: 0, failed: now() < until ? 'unreachable' : 'too_slow' }
  }
  const to = { thread: end.thread, alone: end.alone }
  for (const [sent, { name, path }] of files.entries()) {
    const post = { id: randomUUID(), text: '', files: [{ name, path }] }
    const result = await inTime(until - now(), (mayStart) =>
      place.send(post, { ...to, before: async () => mayStart() && now() < until })
    )
    if (!result && place.isOpen()) {
      return { sent, failed: 'too_slow' }
    }
    if (!result || result.kind === 'later') {
      return { sent, failed: 'unreachable' }
    }
    if (result.kind === 'unknown') {
      return { sent, failed: 'unknown_outcome' }
    }
    if (result.kind === 'never') {
      const failed = result.why === 'too-long' ? 'too_large' : 'rejected'
      return { sent, failed, failedDetail: result.text }
    }
    to.alone ??= result.alone
    to.thread ??= threadAround(result)
  }
  return { sent: files.length }
}

/** Null when it did not begin within `ms`, and then it never does; what has begun is waited for. */
async function inTime<T>(
  ms: number,
  run: (mayStart: () => boolean) => Promise<T>
): Promise<T | null> {
  const over = new AbortController()
  let hasBegun = false
  let isLate = false
  const running = run(() => (hasBegun ||= !isLate))
  const late = delayUnlessAborted(ms, over.signal).then(() => {
    isLate = true
    return hasBegun ? running : null
  })
  try {
    return await Promise.race([running, late])
  } finally {
    over.abort()
  }
}
