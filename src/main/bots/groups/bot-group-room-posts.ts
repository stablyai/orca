// What the owner and a room's members do with its posts beyond sending and answering: a bot's own
// posts and threads, edits, reactions and search.
import { isQuietBotResult, stripQuietBotMarker } from '#shared/bot-quiet-result'
import {
  botGroupRemoteKey,
  type BotGroup,
  type BotGroupMessage,
  type BotGroupRemoteAsk,
  type BotGroupTurn
} from '#shared/bots/groups/bot-group'
import { botGroupReplyMentions } from '#shared/bots/groups/bot-group-mentions'
import {
  BOT_GROUP_ROOM_LIMITS,
  type BotGroupActor,
  type BotGroupMarksPage,
  type BotGroupPostMark,
  type BotGroupPostView,
  type BotGroupSearchHit
} from '#shared/bots/groups/bot-group-room-marks'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { readMarkdownProse } from '#shared/markdown/blank-markdown'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import { InvalidArgumentError } from '../../runtime/rpc/core'
import { botGroupMessageSummary } from './bot-group-attachments'
import { BOT_GROUP_REPLY_BUDGET, leadingWithinReply, replyBytes } from './bot-group-reply-budget'
import { deliverTurn, GroupPostUnscheduledError } from './bot-group-delivery'
import { botGroupRoomTitle } from './bot-group-member-chat-names'
import { assertGroupPostRequest, type BotGroupPostRequest } from './bot-group-post-request'
import type { BotGroupRuntime } from './bot-group-runtime'
import { titleThread } from './bot-group-thread-rename'
import { reserveGroupTurns } from './bot-group-turn-reservation'

export type BotGroupPlace = { groupId: string; threadId?: string }

/** A bot posts in its own words in any room of its group. Each member it names as @Name takes a
 *  turn there under the request the bot serves, so stopping either one ends it. */
export async function postAsGroupBot(
  groups: BotGroupRuntime,
  place: BotGroupPlace,
  actor: { id: string; name: string },
  postId: string,
  text: string,
  request: BotGroupPostRequest,
  /** The post is a scheduled one going out, so its id is its own: false once it was removed. */
  stillScheduled?: () => boolean
): Promise<BotGroupMessage> {
  const { prose, linkData } = await readMarkdownProse(text)
  const { message, stored } = await runKeyedSerializedOperation(
    groups.queues,
    place.groupId,
    async () => {
      const existing = groups.store.message(postId)
      if (existing) {
        if (
          existing.groupId !== place.groupId ||
          existing.author.kind !== 'bot' ||
          existing.author.id !== actor.id
        ) {
          throw new InvalidArgumentError('That post id is already used.')
        }
        return { message: existing, stored: false }
      }
      // Scheduled ids are listed to every member; taking one would keep that post from going out.
      if (!stillScheduled && groups.db.botGroups.marks.readBotGroupScheduled(postId)) {
        throw new InvalidArgumentError('That post id is already used.')
      }
      assertGroupPostRequest(groups, request)
      const room = groups.store.room(place.groupId, place.threadId)
      if (!room.members.some((member) => member.botId === actor.id)) {
        throw new InvalidArgumentError(`${actor.name} is not a member of this room.`)
      }
      const bots = groups.runtime.parts.bots.records.list()
      const listening = (botId: string) =>
        bots.some((bot) => bot.id === botId && !bot.paused) &&
        room.members.some(
          (member) =>
            member.botId === botId && (member.stoppedThroughSequence ?? 0) < request.sequence
        )
      const named = botGroupReplyMentions(prose, room, bots, actor.id, linkData).filter(({ id }) =>
        listening(id)
      )
      // A post that asks no one opens no member's chat.
      const { turns, contexts } =
        named.length === 0
          ? { turns: [], contexts: undefined }
          : await reserveGroupTurns(
              groups,
              room,
              place.threadId,
              bots,
              named.map(({ id }) => id)
            )
      // Opening the members' chats can wait, and the owner may have removed the post meanwhile.
      if (stillScheduled?.() === false) {
        throw new GroupPostUnscheduledError()
      }
      let message!: BotGroupMessage
      // Together: a retry finds the post stored and wakes no one, so half of this must never stay.
      groups.store.transaction(() => {
        message = groups.store.append(
          {
            id: postId,
            groupId: place.groupId,
            ...(place.threadId ? { threadId: place.threadId } : {}),
            author: { kind: 'bot', id: actor.id, name: actor.name },
            posted: true,
            requestSequence: request.sequence,
            requestSessions: request.sessions,
            text,
            createdAt: Date.now(),
            turns
          },
          contexts
        )
        groups.store.setLatest(
          place.groupId,
          { authorName: actor.name, text: botGroupMessageSummary(message), at: message.createdAt },
          { post: message.sequence },
          message.id
        )
        if (place.threadId) {
          titleThread(groups, place.threadId, message)
        }
      })
      return { message, stored: true }
    }
  )
  groups.changed(place.groupId)
  if (stored) {
    for (const turn of message.turns) {
      void deliverTurn(groups, message, turn)
    }
  }
  return message
}

export type FoundGroupPost = { message: BotGroupMessage; turn?: BotGroupTurn }

/** A post by its message id, or a reply by its turn's operation id; only in the caller's group. */
export function findGroupPost(
  groups: BotGroupRuntime,
  groupId: string,
  postId: string
): FoundGroupPost {
  const post = groups.store.message(postId)
  if (post?.groupId === groupId && isShownPost(post)) {
    return { message: post }
  }
  const message = groups.store.operationMessage(postId)
  const turn = message?.turns.find((candidate) => candidate.operationId === postId)
  if (message?.groupId === groupId && turn) {
    return { message, turn }
  }
  throw new InvalidArgumentError('That post is not in this group.')
}

/** Hand-off and mail lines are Orca's own words, not someone's post. */
export function isShownPost(message: BotGroupMessage): boolean {
  return message.author.kind === 'owner' || message.posted === true
}

/** Rewrites the actor's own words where they stand. It starts no turn: members read the new words
 *  the next time the room's history is sent to them. */
export function editGroupPost(
  groups: BotGroupRuntime,
  groupId: string,
  actor: BotGroupActor,
  postId: string,
  text: string
): void {
  const { message, turn } = findGroupPost(groups, groupId, postId)
  if (turn ? turn.botId !== actor.id : !isOwnPost(message, actor)) {
    throw new InvalidArgumentError('Only the one who wrote a post can edit it.')
  }
  if (turn && typeof turn.reply !== 'string') {
    throw new InvalidArgumentError('That reply is not finished yet, so there is nothing to edit.')
  }
  groups.db.botGroups.marks.setBotGroupEdit(
    { groupId, threadId: message.threadId, postId },
    text,
    Date.now()
  )
  groups.changed(groupId)
}

function isOwnPost(message: BotGroupMessage, actor: BotGroupActor): boolean {
  if (actor.id !== null) {
    return message.author.kind === 'bot' && message.author.id === actor.id
  }
  // An automation's run and a command are kept as they ran.
  return message.author.kind === 'owner' && !message.automationRun && !message.command
}

const EMOJI = new RegExp('^\\p{RGI_Emoji}$', 'v')

export function reactToGroupPost(
  groups: BotGroupRuntime,
  groupId: string,
  actor: BotGroupActor,
  input: { postId: string; emoji: string; remove?: boolean }
): void {
  const { postId, emoji, remove } = input
  const { message } = findGroupPost(groups, groupId, postId)
  if (!remove) {
    if (!EMOJI.test(emoji)) {
      throw new InvalidArgumentError('A reaction is one emoji, such as 👍.')
    }
    if (
      groups.db.botGroups.marks.countOtherBotGroupReactions(postId, actor, emoji) >=
      BOT_GROUP_ROOM_LIMITS.reactionsPerActor
    ) {
      throw new InvalidArgumentError('That is the most reactions one member can leave on a post.')
    }
  }
  groups.db.botGroups.marks.setBotGroupReaction(
    { groupId, threadId: message.threadId, postId },
    actor,
    emoji,
    !remove
  )
  groups.changed(groupId)
}

const SNIPPET = 280

export function searchGroupPosts(
  groups: BotGroupRuntime,
  groupId: string,
  query: string,
  limit = 20
): BotGroupSearchHit[] {
  const group = groups.store.get(groupId)
  const words = [...new Set(query.split(/\s+/).filter(Boolean))].slice(0, 12)
  return groups.db.botGroups.marks.searchBotGroupPosts(groupId, words, limit).flatMap((row) => {
    const text = stripQuietBotMarker(row.text).replace(/\s+/g, ' ').trim()
    if (!text || isQuietBotResult(row.text)) {
      return []
    }
    return [
      {
        postId: row.postId,
        ...(row.threadId
          ? { threadId: row.threadId, threadTitle: botGroupRoomTitle(group, row.threadId) }
          : {}),
        author: row.author,
        text: snippetAround(text, words[0] ?? ''),
        at: row.at
      }
    ]
  })
}

function snippetAround(text: string, word: string): string {
  // Not by a lower-cased copy, whose offsets can differ.
  const found = text.search(new RegExp(word.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&'), 'iu'))
  const from = found > SNIPPET / 2 ? found - SNIPPET / 2 : 0
  const cut = sliceAtCodeUnitLimit(text.slice(from), SNIPPET)
  return `${from > 0 ? '…' : ''}${cut}${from + cut.length < text.length ? '…' : ''}`
}

/** The page of a room's marks after the post `after`. */
export function groupMarksPage(
  groups: BotGroupRuntime,
  { groupId, threadId }: BotGroupPlace,
  after = ''
): BotGroupMarksPage {
  const { marks: store } = groups.db.botGroups
  const reactions = store.listBotGroupReactions(groupId, threadId, after)
  const editBytes = store.listBotGroupEditSizes(groupId, threadId, after)
  const threads = new Map(
    (threadId ? [] : (groups.store.get(groupId).threads ?? [])).flatMap(({ id, rootPostId }) =>
      rootPostId && rootPostId > after ? [[rootPostId, id]] : []
    )
  )
  const postIds = [...new Set([...reactions.keys(), ...editBytes.keys(), ...threads.keys()])].sort()
  // Only words that can fit are read; what they take in the reply is measured below.
  let bytes = 0
  const end = postIds.findIndex((postId, index) => {
    bytes += editBytes.get(postId) ?? 0
    return index > 0 && bytes > BOT_GROUP_REPLY_BUDGET
  })
  const near = end === -1 ? postIds : postIds.slice(0, end)
  const edits = store.readBotGroupEdits(near.filter((postId) => editBytes.has(postId)))
  const marks = leadingWithinReply(
    near.map((postId): BotGroupPostMark => {
      const edit = edits.get(postId)
      const opened = threads.get(postId)
      return {
        postId,
        reactions: reactions.get(postId) ?? [],
        ...(edit ? { edit } : {}),
        ...(opened
          ? {
              thread: {
                threadId: opened,
                replies: store.countBotGroupThreadPosts(groupId, opened)
              }
            }
          : {})
      }
    })
  )
  return { marks, ...(marks.length < postIds.length ? { next: marks.at(-1)?.postId } : {}) }
}

const SHORTENED = 8_000

/** The newest messages that fit one reply. One too long by itself keeps the start of each post. */
export function newestWithinReply(views: readonly BotGroupMessageView[]): BotGroupMessageView[] {
  const shown = leadingWithinReply(views.toReversed()).toReversed()
  return shown.length === 1 && replyBytes(shown[0]) > BOT_GROUP_REPLY_BUDGET
    ? shown.map((view) => ({
        ...view,
        posts: view.posts.map((post) =>
          post.text.length > SHORTENED
            ? {
                ...post,
                text: sliceAtCodeUnitLimit(post.text, SHORTENED),
                shortened: true as const
              }
            : post
        )
      }))
    : shown
}

/** The message that shows a post, a reply or an answer from another computer. */
export function messageShowing(
  groups: BotGroupRuntime,
  groupId: string,
  postId: string
): BotGroupMessage {
  // A late answer is on a line of its own; its question's post keeps only a mark of it.
  const answered = groups.store.message(`reply:${postId}`) ?? groups.store.remoteAskMessage(postId)
  return answered?.groupId === groupId &&
    answered.remoteAsks?.some((ask) => ask.requestId === postId && answerText(ask))
    ? answered
    : findGroupPost(groups, groupId, postId).message
}

const answerText = ({ reply }: BotGroupRemoteAsk) => (reply?.kind === 'answer' ? reply.text : '')

export type BotGroupMessageView = { sequence: number; posts: BotGroupPostView[] }

/** What each message shows, by its place in the room. */
export function viewGroupPosts(
  groups: BotGroupRuntime,
  place: BotGroupPlace,
  messages: readonly BotGroupMessage[]
): BotGroupMessageView[] {
  const { marks } = groups.db.botGroups
  const reactions = marks.listBotGroupReactions(place.groupId, place.threadId)
  const edits = marks.readBotGroupEdits(
    messages.flatMap(({ id, turns }) => [id, ...turns.map(({ operationId }) => operationId)])
  )
  const view = (postId: string, author: BotGroupActor, text: string, at: number) => {
    const edit = edits.get(postId)
    const left = reactions.get(postId)
    return {
      postId,
      author,
      text: edit?.text ?? text,
      at,
      ...(edit ? { edited: true as const } : {}),
      ...(left?.length
        ? {
            reactions: left.map(({ emoji, by }) => ({
              emoji,
              by: by.map((actor) => actor.name)
            }))
          }
        : {})
    }
  }
  const postsOf = (message: BotGroupMessage) => [
    ...(isShownPost(message)
      ? [
          {
            ...view(
              message.id,
              message.author.kind === 'bot'
                ? { id: message.author.id, name: message.author.name }
                : { id: null, name: 'Owner' },
              message.text,
              message.createdAt
            ),
            ...(message.images?.length
              ? { images: message.images.map(({ path, name }) => ({ path, name })) }
              : {})
          }
        ]
      : []),
    ...message.turns.flatMap((turn) =>
      typeof turn.reply === 'string' && !isQuietBotResult(turn.reply)
        ? [
            view(
              turn.operationId,
              { id: turn.botId, name: turn.botName },
              stripQuietBotMarker(turn.reply),
              message.createdAt
            )
          ]
        : []
    ),
    ...(message.remoteAsks ?? []).flatMap((ask) => {
      const text = answerText(ask)
      const author = { id: botGroupRemoteKey(ask), name: `${ask.name} (${ask.computer})` }
      return text && !isQuietBotResult(text)
        ? [view(ask.requestId, author, stripQuietBotMarker(text), message.createdAt)]
        : []
    })
  ]
  return messages.map((message) => ({ sequence: message.sequence, posts: postsOf(message) }))
}

export function groupThreads(group: BotGroup): { threadId: string; title: string }[] {
  return (group.threads ?? []).map(({ id }) => ({
    threadId: id,
    title: botGroupRoomTitle(group, id)
  }))
}
