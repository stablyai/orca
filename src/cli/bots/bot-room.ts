// `orca bot room …`: a group room from a member's own chat, over `bots.groups.*`. The host finds the
// room by the chat's verified session.
import { randomUUID } from 'node:crypto'
import {
  parseBotGroupPostLink,
  formatBotGroupPostLink
} from '../../shared/bots/groups/bot-group-post-link'
import type {
  BotGroupActor,
  BotGroupCanvas,
  BotGroupScheduledPost,
  BotGroupSearchHit
} from '../../shared/bots/groups/bot-group-room-marks'
import { readTextOrFileFlag } from '../arguments/command-body-input'
import {
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getPresentStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { readMessageText, scheduledFor } from '../slack/slack-action-args'

type Flags = HandlerContext['flags']

type RoomView = {
  groupId: string
  groupName: string
  threadId?: string
  threads: { threadId: string; title: string }[]
  posts: {
    postId: string
    author: BotGroupActor
    text: string
    at: number
    edited?: true
    reactions?: { emoji: string; by: string[] }[]
  }[]
  beforeSequence?: number
}

function thread(flags: Flags): { threadId?: string } {
  const threadId = getPresentStringFlag(flags, 'thread')
  return threadId ? { threadId } : {}
}

/** A flag's post as an id, or the link `room read` and Copy link give. */
function postId(flags: Flags, flag = 'post'): string {
  const value = getRequiredStringFlag(flags, flag).trim()
  if (!value.startsWith('orca:')) {
    return value
  }
  const linked = parseBotGroupPostLink(value)?.postId
  if (!linked) {
    throw new RuntimeClientError('invalid_argument', 'That link does not name a post.')
  }
  return linked
}

const nameOf = (author: BotGroupActor) => (author.id === null ? 'Owner' : author.name)

function formatRoom(view: RoomView): string {
  const title = view.threads.find((entry) => entry.threadId === view.threadId)?.title
  const posts = view.posts.map((post) =>
    [
      `[${post.postId}] ${nameOf(post.author)} · ${new Date(post.at).toISOString()}${post.edited ? ' · edited' : ''}`,
      post.text,
      ...(post.reactions?.length
        ? [post.reactions.map(({ emoji, by }) => `${emoji} ${by.join(', ')}`).join('  ')]
        : []),
      `Link: ${formatBotGroupPostLink({ groupId: view.groupId, threadId: view.threadId, postId: post.postId })}`
    ].join('\n')
  )
  return [
    title ? `${view.groupName} › ${title}` : view.groupName,
    ...(posts.length > 0 ? posts : ['No posts yet.']),
    ...(view.beforeSequence ? [`Older posts: --before ${view.beforeSequence}`] : []),
    ...(view.threads.length > 0
      ? [
          ['Threads:', ...view.threads.map((entry) => `  ${entry.threadId}  ${entry.title}`)].join(
            '\n'
          )
        ]
      : [])
  ].join('\n\n')
}

function formatScheduled(posts: readonly BotGroupScheduledPost[]): string {
  return posts.length === 0
    ? 'Nothing is scheduled.'
    : posts
        .map(
          (post) =>
            `[${post.id}] ${nameOf(post.author)} · ${new Date(post.dueAt).toISOString()}${post.error ? ` · not sent: ${post.error}` : ''}\n${post.text}`
        )
        .join('\n\n')
}

export const BOT_ROOM_HANDLERS: Record<string, CommandHandler> = {
  'bot room read': async ({ flags, client, json }) => {
    const beforeSequence = getOptionalPositiveIntegerFlag(flags, 'before')
    const result = await client.call<RoomView>('bots.groups.view', {
      ...thread(flags),
      ...(flags.has('post') ? { postId: postId(flags) } : {}),
      ...(beforeSequence ? { beforeSequence } : {})
    })
    printResult(result, json, formatRoom)
  },
  'bot room search': async ({ flags, client, json }) => {
    const limit = getOptionalPositiveIntegerFlag(flags, 'limit')
    const result = await client.call<{ groupId: string; hits: BotGroupSearchHit[] }>(
      'bots.groups.search',
      { query: getRequiredStringFlag(flags, 'query'), ...(limit ? { limit } : {}) }
    )
    printResult(result, json, ({ groupId, hits }) =>
      hits.length === 0
        ? 'No posts hold all of those words.'
        : hits
            .map(
              (hit) =>
                `[${hit.postId}] ${nameOf(hit.author)}${hit.threadTitle ? ` in ${hit.threadTitle}` : ''} · ${new Date(hit.at).toISOString()}\n${hit.text}\nLink: ${formatBotGroupPostLink({ groupId, threadId: hit.threadId, postId: hit.postId })}`
            )
            .join('\n\n')
    )
  },
  'bot room post': async ({ flags, client, json, cwd }) => {
    const text = await readMessageText(flags, cwd, true)
    const newThread = getPresentStringFlag(flags, 'new-thread')
    const { postAt } = scheduledFor(getPresentStringFlag(flags, 'at'), Date.now())
    const under = flags.has('under') ? { rootPostId: postId(flags, 'under') } : {}
    if (
      (newThread || flags.has('under')) &&
      (flags.has('thread') || postAt !== undefined || (newThread && flags.has('under')))
    ) {
      throw new RuntimeClientError(
        'invalid_argument',
        '--new-thread and --under each post now, in a thread of their own: use one, without --thread and --at.'
      )
    }
    if (postAt !== undefined) {
      const result = await client.call<{ post: BotGroupScheduledPost }>('bots.groups.schedule', {
        ...thread(flags),
        postId: randomUUID(),
        text,
        dueAt: postAt * 1000
      })
      printResult(
        result,
        json,
        ({ post }) => `Scheduled for ${new Date(post.dueAt).toISOString()} as ${post.id}.`
      )
      return
    }
    const result = await client.call<{
      groupId: string
      threadId?: string
      postId: string
      woke: string[]
    }>('bots.groups.post', {
      ...thread(flags),
      ...(newThread ? { newThread } : {}),
      ...under,
      postId: randomUUID(),
      text
    })
    printResult(result, json, ({ woke, ...place }) =>
      [
        `Posted as ${place.postId}.`,
        ...(place.threadId ? [`Thread: ${place.threadId}`] : []),
        `Link: ${formatBotGroupPostLink(place)}`,
        woke.length > 0 ? `Asked ${woke.join(', ')} to take a turn.` : 'It woke no one.'
      ].join('\n')
    )
  },
  'bot room edit': async ({ flags, client, json, cwd }) => {
    const result = await client.call('bots.groups.editPost', {
      postId: postId(flags),
      text: await readMessageText(flags, cwd, true)
    })
    printResult(result, json, () => 'Edited.')
  },
  'bot room react': async ({ flags, client, json }) => {
    const remove = flags.has('remove')
    const result = await client.call('bots.groups.react', {
      postId: postId(flags),
      emoji: getRequiredStringFlag(flags, 'emoji').trim(),
      ...(remove ? { remove } : {})
    })
    printResult(result, json, () => (remove ? 'Removed the reaction.' : 'Reacted.'))
  },
  'bot room scheduled': async ({ flags, client, json }) => {
    const cancel = getOptionalStringFlag(flags, 'cancel')
    if (cancel) {
      const result = await client.call('bots.groups.unschedule', { postId: cancel })
      printResult(result, json, () => 'Canceled.')
      return
    }
    const result = await client.call<{ posts: BotGroupScheduledPost[] }>(
      'bots.groups.scheduled',
      {}
    )
    printResult(result, json, ({ posts }) => formatScheduled(posts))
  },
  'bot room canvas': async ({ flags, client, json, cwd }) => {
    const text = await readTextOrFileFlag(flags, cwd, 'text', false)
    const revision = getPresentStringFlag(flags, 'revision')
    const append = flags.has('append')
    if (text === undefined) {
      const result = await client.call<BotGroupCanvas>('bots.groups.canvas', thread(flags))
      printResult(result, json, (canvas) =>
        canvas.revision === null
          ? 'This room has no canvas yet. Write one with --text or --text-file.'
          : `Revision: ${canvas.revision}\n\n${canvas.text}`
      )
      return
    }
    if (append && revision) {
      throw new RuntimeClientError('invalid_argument', 'Use either --revision or --append.')
    }
    const result = await client.call<BotGroupCanvas>('bots.groups.canvasWrite', {
      ...thread(flags),
      text,
      ...(revision ? { revision } : {}),
      ...(append ? { append } : {})
    })
    printResult(result, json, (canvas) => `Saved. Revision: ${canvas.revision}`)
  }
}
