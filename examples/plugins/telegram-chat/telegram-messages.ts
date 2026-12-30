import type { Incoming, IncomingFile, Person, Place, Quote } from 'orca/chat'
import type { Entity, Message, Room, User } from './telegram-api'

export const nameOf = (user: User): string =>
  [user.first_name, user.last_name].filter(Boolean).join(' ')
export const toPerson = (user: User): Person => ({
  id: String(user.id),
  name: nameOf(user),
  handle: user.username && `@${user.username}`,
  bot: user.is_bot || undefined
})
export const toPlace = (room: Room): Place => ({
  id: String(room.id),
  kind: room.type === 'private' ? 'direct' : 'group',
  name: room.title
})
/** Telegram also names a thread for a plain reply in a big group; only a topic is one. */
export const threadOf = (message: Message): string | undefined =>
  message.is_topic_message && message.message_thread_id !== 1
    ? String(message.message_thread_id)
    : undefined

const wordsOf = (message: Message): string => message.text ?? message.caption ?? ''
const entitiesOf = (message: Message): Entity[] =>
  message.entities ?? message.caption_entities ?? []

/** The words with the address behind each link, and without what `isLeftOut` names. */
function readable(
  message: Message,
  isLeftOut: (entity: Entity, words: string) => boolean = () => false
): string {
  const text = wordsOf(message)
  let read = ''
  let end = 0
  for (const entity of entitiesOf(message).toSorted((a, b) => a.offset - b.offset)) {
    const { type, offset, length, url } = entity
    const words = text.slice(offset, offset + length)
    if (offset >= end && isLeftOut(entity, words)) {
      read += text.slice(end, offset)
      end = offset + length
    } else if (offset >= end && type === 'text_link' && url && url !== words) {
      read += `${text.slice(end, offset + length)} (${url})`
      end = offset + length
    }
  }
  return (read + text.slice(end)).trim()
}

export function filesOf(message: Message): IncomingFile[] {
  const { message_id: id, photo, document, voice, audio, video, video_note: note } = message
  const largest = photo?.reduce((best, next) =>
    (next.file_size ?? 0) >= (best.file_size ?? 0) ? next : best
  )
  const named = [
    [largest, `photo-${id}.jpg`],
    [document, `file-${id}`],
    [voice, `voice-${id}.ogg`],
    [audio, `audio-${id}.mp3`],
    [video, `video-${id}.mp4`],
    [note, `video-note-${id}.mp4`]
  ] as const
  return named.flatMap(([file, name]) =>
    file ? [{ id: file.file_id, name: file.file_name ?? name }] : []
  )
}

/** Who wrote something first; often Telegram tells only the name. */
function originOf(origin: Message['forward_origin']): Quote['sender'] {
  const { sender_user: user, sender_user_name: hidden, sender_chat, chat } = origin ?? {}
  return user ? toPerson(user) : { name: hidden ?? (sender_chat ?? chat)?.title }
}

/** The message that somebody answers, or the words of it that they marked. */
function quoteOf(message: Message): Quote | undefined {
  const { reply_to_message: answered, external_reply: elsewhere, quote } = message
  if (elsewhere) {
    return { sender: originOf(elsewhere.origin), text: quote?.text }
  }
  // In a topic every message seems to answer the one that opened it.
  if (!answered || String(answered.message_id) === threadOf(message)) {
    return undefined
  }
  if (answered.chat && answered.chat.id !== message.chat.id) {
    return { sender: answered.from && toPerson(answered.from), text: quote?.text }
  }
  return {
    id: String(answered.message_id),
    sender: answered.from && toPerson(answered.from),
    text: quote?.text ?? readable(answered),
    files: filesOf(answered)
  }
}

/** One question: a message, or an album, which comes as several. Undefined if nobody said anything. */
export function toIncoming(parts: Message[], me: User): Incoming | undefined {
  const [first] = parts
  const { from, sender_chat: spoken, chat } = first!
  // A channel or a hidden admin is no person whom somebody could allow to ask.
  if (!from || spoken || from.id === me.id) {
    return undefined
  }
  const handle = `@${me.username}`.toLowerCase()
  const isMe = ({ type, user }: Entity, words: string): boolean =>
    (type === 'mention' && words.toLowerCase() === handle) ||
    (type === 'text_mention' && user?.id === me.id)
  // Forwarded, or written by another bot on the sender's behalf.
  const isTheirs = (part: Message): boolean => !part.forward_origin && !part.via_bot
  const own = parts.filter(isTheirs)
  const passedOn = parts.filter((part) => !isTheirs(part))
  const named = own.flatMap((part) =>
    entitiesOf(part).map((entity) => {
      const words = wordsOf(part).slice(entity.offset, entity.offset + entity.length)
      const isCommand = entity.type === 'bot_command' && words.includes('@')
      if (isMe(entity, words) || (isCommand && words.toLowerCase().endsWith(handle))) {
        return 'me' as const
      }
      return isCommand || entity.type.endsWith('mention') ? ('others' as const) : undefined
    })
  )
  const replyTo = quoteOf(first!)
  const answers =
    first!.reply_to_message && replyTo?.id ? first!.reply_to_message.from?.id : undefined
  const isForMe = named.includes('me') || answers === me.id
  const isForOthers = named.includes('others') || (answers !== undefined && answers !== from.id)
  const files = own.flatMap(filesOf)
  const text = own
    .map((part) => readable(part, isMe).replace(new RegExp(`^(/\\w+)${handle}`, 'i'), '$1'))
    .filter(Boolean)
    .join('\n')
  if (
    !text &&
    files.length === 0 &&
    passedOn.every((part) => !wordsOf(part) && !filesOf(part).length) &&
    !isForMe
  ) {
    return undefined
  }
  return {
    id: String(first!.message_id),
    chat: toPlace(chat),
    thread: threadOf(first!),
    sender: toPerson(from),
    sentAt: first!.date * 1000,
    text,
    files,
    forwarded: passedOn.map((part) => ({
      sender: part.via_bot ? toPerson(part.via_bot) : originOf(part.forward_origin),
      text: readable(part),
      files: filesOf(part)
    })),
    addressed: isForMe ? 'me' : isForOthers ? 'others' : 'nobody',
    replyTo
  }
}
