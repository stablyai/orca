// Reactions, edits, search, scheduled posts and the canvas of group rooms. The owner calls them from
// a window or phone; a bot only from its member chat, for the group that chat belongs to.
import type { BotGroupActor } from '#shared/bots/groups/bot-group-room-marks'
import {
  BOT_GROUP_ROOM_LIMITS,
  BotGroupCanvasRead,
  BotGroupCanvasWrite,
  BotGroupEditPost,
  BotGroupMarks,
  BotGroupPost,
  BotGroupReact,
  BotGroupSchedule,
  BotGroupScheduled,
  BotGroupSearch,
  BotGroupUnschedule,
  BotGroupView
} from '#shared/bots/groups/bot-group-room-marks'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import type { BotGroupRuntime } from '../../../../../bots/groups/bot-group-runtime'
import { loadBotSubsystems } from '../../../../construction/bot-subsystems-slot'
import { loadOrchestrationDbClass } from '../../../../orchestration/db/orchestration-db-class'
import { sessionCallerOf } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { isPersonRpcCaller } from '../../../callers/rpc-caller-identity'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../../core'

type RoomCaller = {
  groups: BotGroupRuntime
  actor: BotGroupActor
  groupId: string
  threadId: string | undefined
  /** A bot's own chat in the group, which its posts are held to; absent for the owner. */
  sessionId?: string
}

const loadPosts = () => import('../../../../../bots/groups/bot-group-room-posts')
const loadScheduled = () => import('../../../../../bots/groups/bot-group-scheduled-posts')
const loadRequest = () => import('../../../../../bots/groups/bot-group-post-request')
const loadBudget = () => import('../../../../../bots/groups/bot-group-reply-budget')
const loadCanvas = () => import('../../../../../bots/groups/bot-group-canvas')

/** Who calls and which room: the session the host verified decides a bot's group, never its params. */
export async function roomCaller(
  params: { groupId?: string; threadId?: string },
  context: Pick<RpcContext, 'runtime' | 'caller' | 'orchestrationCaller' | 'plugin'>
): Promise<RoomCaller> {
  context.runtime.bots.assertEnabled()
  const threadId = params.threadId === 'main' ? undefined : params.threadId
  // Room storage may create the orchestration DB synchronously.
  const [bots] = await Promise.all([loadBotSubsystems(), loadOrchestrationDbClass()])
  const groups = bots.runtimeBotGroups(context.runtime)
  const sessionId = sessionCallerOf(context.orchestrationCaller)?.sessionId
  if (!sessionId && isPersonRpcCaller(context)) {
    if (!params.groupId) {
      throw new InvalidArgumentError('Missing group')
    }
    groups.store.room(params.groupId, threadId)
    return { groups, actor: { id: null, name: 'Owner' }, groupId: params.groupId, threadId }
  }
  const found = isBotGroupMemberSession(sessionId) ? groups.store.memberOf(sessionId) : null
  const bot = found && context.runtime.bots.list().find((entry) => entry.id === found.member.botId)
  if (!found || !bot || (params.groupId && params.groupId !== found.group.id)) {
    throw new InvalidArgumentError(
      'Only a bot in the group can do this, from its chat in one of the group’s rooms.'
    )
  }
  const place = params.threadId === undefined ? found.threadId : threadId
  // Refuses a thread that is no longer in the group.
  groups.store.room(found.group.id, place)
  return {
    groups,
    actor: { id: bot.id, name: bot.name },
    groupId: found.group.id,
    threadId: place,
    sessionId: found.member.sessionId
  }
}

export const BOT_GROUP_ROOM_METHODS = [
  defineMethod({
    name: 'bots.groups.marks',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotGroupMarks,
    handler: async (params, context) => {
      const { groups, groupId, threadId } = await roomCaller(params, context)
      const { groupMarksPage } = await loadPosts()
      return groupMarksPage(groups, { groupId, threadId }, params.after)
    }
  }),
  defineMethod({
    name: 'bots.groups.view',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotGroupView,
    handler: async (params, context) => {
      const { groups, groupId, threadId } = await roomCaller(params, context)
      const { findGroupPost, groupThreads, viewGroupPosts } = await loadPosts()
      const group = groups.store.get(groupId)
      const room = { groupId, groupName: group.name, threads: groupThreads(group) }
      if (params.postId) {
        const { message } = findGroupPost(groups, groupId, params.postId)
        const place = { groupId, threadId: message.threadId }
        return {
          ...room,
          threadId: message.threadId,
          posts: viewGroupPosts(groups, place, [message])
            .flatMap(({ posts }) => posts)
            .filter((post) => post.postId === params.postId)
        }
      }
      const messages = groups.store.roomMessages(groupId, threadId, 40, params.beforeSequence)
      const { leadingWithinReply } = await loadBudget()
      const shown = leadingWithinReply(
        viewGroupPosts(groups, { groupId, threadId }, messages).toReversed()
      ).toReversed()
      const first = shown[0]?.sequence
      const earlier =
        first !== undefined && groups.store.roomMessages(groupId, threadId, 1, first).length > 0
      return {
        ...room,
        threadId,
        posts: shown.flatMap(({ posts }) => posts),
        ...(earlier ? { beforeSequence: first } : {})
      }
    }
  }),
  defineMethod({
    name: 'bots.groups.search',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotGroupSearch,
    handler: async (params, context) => {
      const { groups, groupId } = await roomCaller(params, context)
      const { searchGroupPosts } = await loadPosts()
      return { groupId, hits: searchGroupPosts(groups, groupId, params.query, params.limit) }
    }
  }),
  defineMethod({
    name: 'bots.groups.post',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotGroupPost,
    handler: async (params, context) => {
      const { groups, actor, groupId, threadId, sessionId } = await roomCaller(params, context)
      if (actor.id === null || !sessionId) {
        throw new InvalidArgumentError('Post as yourself from the room’s message box.')
      }
      const { postAsGroupBot } = await loadPosts()
      const { assertGroupPostRequest, groupPostRequest } = await loadRequest()
      const request = await groupPostRequest(groups, sessionId)
      const bot = { id: actor.id, name: actor.name }
      let place = { groupId, threadId }
      // A retried call finds its post already stored and starts no second thread.
      const sent = groups.store.message(params.postId)
      if (sent) {
        place = { groupId, threadId: sent.threadId }
      } else {
        // Before a thread is made for a post that would be refused.
        assertGroupPostRequest(groups, request)
        if (groups.db.botGroups.marks.readBotGroupScheduled(params.postId)) {
          throw new InvalidArgumentError('That post id is already used.')
        }
      }
      if (!sent && params.rootPostId) {
        const { rootPostId } = params
        const { threadId: opened } = await groups.newThread(groupId, { openTab: true, rootPostId })
        place = { groupId, threadId: opened }
      } else if (!sent && params.newThread) {
        const made = await groups.newThread(groupId, {
          openTab: true,
          threadId: `bot-group-thread-${params.postId}`
        })
        if (!made.group.threads?.find((thread) => thread.id === made.threadId)?.title) {
          await groups.renameThread({ groupId, threadId: made.threadId, title: params.newThread })
        }
        place = { groupId, threadId: made.threadId }
      }
      const message = await postAsGroupBot(groups, place, bot, params.postId, params.text, request)
      return {
        ...place,
        postId: message.id,
        woke: message.turns.map((turn) => turn.botName)
      }
    }
  }),
  defineMethod({
    name: 'bots.groups.react',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotGroupReact,
    handler: async (params, context) => {
      const { groups, actor, groupId } = await roomCaller(params, context)
      const { reactToGroupPost } = await loadPosts()
      reactToGroupPost(groups, groupId, actor, params)
      return { ok: true }
    }
  }),
  defineMethod({
    name: 'bots.groups.editPost',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotGroupEditPost,
    handler: async (params, context) => {
      const { groups, actor, groupId } = await roomCaller(params, context)
      const { editGroupPost } = await loadPosts()
      // A send holds the queue from reading the edits to storing its post, so none falls in between.
      await runKeyedSerializedOperation(groups.queues, groupId, async () =>
        editGroupPost(groups, groupId, actor, params.postId, params.text)
      )
      return { ok: true }
    }
  }),
  defineMethod({
    name: 'bots.groups.schedule',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotGroupSchedule,
    handler: async (params, context) => {
      const { groups, actor, groupId, threadId, sessionId } = await roomCaller(params, context)
      const { armGroupScheduledPosts } = await loadScheduled()
      const { assertGroupPostRequest, groupPostRequest } = await loadRequest()
      const request = sessionId ? await groupPostRequest(groups, sessionId) : undefined
      if (request) {
        assertGroupPostRequest(groups, request)
      }
      if (groups.store.message(params.postId)) {
        throw new InvalidArgumentError('That post id is already used.')
      }
      const waiting = groups.db.botGroups.marks.readBotGroupScheduled(params.postId)
      if (waiting) {
        // A retry of the same call finds its post waiting; any other use of the id is refused.
        if (
          waiting.groupId === groupId &&
          waiting.threadId === threadId &&
          waiting.author.id === actor.id &&
          waiting.text === params.text &&
          waiting.dueAt === params.dueAt
        ) {
          return { post: waiting }
        }
        throw new InvalidArgumentError('That post id is already used.')
      }
      if (params.dueAt <= Date.now()) {
        throw new InvalidArgumentError('Pick a time that has not passed.')
      }
      const post = {
        id: params.postId,
        groupId,
        ...(threadId ? { threadId } : {}),
        author: actor,
        text: params.text,
        dueAt: params.dueAt
      }
      const { BOT_GROUP_REPLY_BUDGET, replyBytes } = await loadBudget()
      const listed = groups.db.botGroups.marks.listBotGroupScheduled(groupId)
      if (
        listed.length >= BOT_GROUP_ROOM_LIMITS.scheduledPerGroup ||
        (listed.length > 0 && replyBytes([...listed, post]) > BOT_GROUP_REPLY_BUDGET)
      ) {
        throw new InvalidArgumentError('This group has as many scheduled posts as it can hold.')
      }
      groups.db.botGroups.marks.addBotGroupScheduled(post, request)
      armGroupScheduledPosts(groups)
      groups.changed(groupId)
      return { post }
    }
  }),
  defineMethod({
    name: 'bots.groups.scheduled',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotGroupScheduled,
    handler: async (params, context) => {
      const { groups, groupId } = await roomCaller(params, context)
      return { posts: groups.db.botGroups.marks.listBotGroupScheduled(groupId) }
    }
  }),
  defineMethod({
    name: 'bots.groups.unschedule',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotGroupUnschedule,
    handler: async (params, context) => {
      const { groups, actor, groupId } = await roomCaller(params, context)
      const post = groups.db.botGroups.marks
        .listBotGroupScheduled(groupId)
        .find((entry) => entry.id === params.postId)
      if (!post || groups.store.message(post.id)) {
        throw new InvalidArgumentError('That scheduled post was already sent or removed.')
      }
      if (actor.id !== null && post.author.id !== actor.id) {
        throw new InvalidArgumentError('Only its author or the owner can remove a scheduled post.')
      }
      groups.db.botGroups.marks.removeBotGroupScheduled(post.id)
      groups.changed(groupId)
      return { ok: true }
    }
  }),
  defineMethod({
    name: 'bots.groups.canvas',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotGroupCanvasRead,
    handler: async (params, context) => {
      const { groups, groupId, threadId } = await roomCaller(params, context)
      const { readGroupCanvas } = await loadCanvas()
      return readGroupCanvas(groups, { groupId, threadId }, params.create)
    }
  }),
  defineMethod({
    name: 'bots.groups.canvasWrite',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotGroupCanvasWrite,
    handler: async (params, context) => {
      const { groups, groupId, threadId } = await roomCaller(params, context)
      const { writeGroupCanvas } = await loadCanvas()
      return writeGroupCanvas(groups, { groupId, threadId }, params)
    }
  })
]
