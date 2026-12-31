import * as z from 'zod'
import { isAdmissibleAgentJournalRenderItem } from '../../../src/shared/agent-session/journal/agent-session-journal-schemas'
import type { AgentJournalRenderItem } from '../../../src/shared/agent-session/journal/agent-session-journal-types'
import {
  BotGroupSchema,
  BotGroupMessageSchema,
  BotGroupPostedReplySchema
} from '../../../src/shared/bots/groups/bot-group-schema'
import {
  BotGroupPostMarkSchema,
  BotGroupScheduledPostSchema,
  BotGroupSearchHitSchema
} from '../../../src/shared/bots/groups/bot-group-room-marks'
import { BotGroupReplyPosition } from '../../../src/shared/bots/groups/bot-group-command-schemas'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../transport/rpc/rpc-operation-result-reader'

export const groupList = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bot-groups.list',
    method: 'bots.groups.list',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('groups', z.object({ groups: z.array(BotGroupSchema) }))
  })
)
export const BotGroupRoomReadSchema = z.object({
  group: BotGroupSchema,
  messages: z.array(BotGroupMessageSchema),
  replies: z.array(BotGroupPostedReplySchema).optional(),
  nextReply: BotGroupReplyPosition.optional(),
  replyCursor: z.number().int().nonnegative().optional(),
  hasEarlier: z.boolean()
})
export const groupRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bot-groups.read',
    method: 'bots.groups.read',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('group', BotGroupRoomReadSchema)
  })
)
/** One post as it reads now: the message a thread was opened from. */
export const groupPostView = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bot-groups.view',
    method: 'bots.groups.view',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'group-post-view',
      z.object({
        posts: z.array(
          z.object({
            postId: z.string(),
            author: z.object({ id: z.string().nullable(), name: z.string() }),
            text: z.string(),
            images: z.array(z.object({ path: z.string(), name: z.string() })).optional()
          })
        )
      })
    )
  })
)
export const groupMarks = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bot-groups.marks',
    method: 'bots.groups.marks',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'group-marks',
      z.object({ marks: z.array(BotGroupPostMarkSchema), next: z.string().optional() })
    )
  })
)
export const groupReact = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bot-groups.react',
    method: 'bots.groups.react',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('group-reacted', z.object({ ok: z.literal(true) }))
  })
)
export const groupEditPost = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bot-groups.edit-post',
    method: 'bots.groups.editPost',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('group-post-edited', z.object({ ok: z.literal(true) }))
  })
)
export const groupSearch = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bot-groups.search',
    method: 'bots.groups.search',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('group-search', z.object({ hits: z.array(BotGroupSearchHitSchema) }))
  })
)
export const groupSchedule = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bot-groups.schedule',
    method: 'bots.groups.schedule',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('group-scheduled', z.object({ post: BotGroupScheduledPostSchema }))
  })
)
export const groupScheduled = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bot-groups.scheduled',
    method: 'bots.groups.scheduled',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'group-schedule-list',
      z.object({ posts: z.array(BotGroupScheduledPostSchema) })
    )
  })
)
export const groupUnschedule = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bot-groups.unschedule',
    method: 'bots.groups.unschedule',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('group-unscheduled', z.object({ ok: z.literal(true) }))
  })
)
export const groupCanvas = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bot-groups.canvas',
    method: 'bots.groups.canvas',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('group-canvas', z.object({ path: z.string().min(1) }))
  })
)
export const groupTurnRows = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bot-groups.turn-rows',
    method: 'bots.groups.turnRows',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'group-turn-rows',
      z.object({
        items: z.array(z.custom<AgentJournalRenderItem>(isAdmissibleAgentJournalRenderItem))
      })
    )
  })
)
export const groupCreate = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bot-groups.create',
    method: 'bots.groups.create',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('group-created', z.object({ group: BotGroupSchema }))
  })
)
export const groupUpdate = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bot-groups.update',
    method: 'bots.groups.update',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('group-updated', z.object({ group: BotGroupSchema }))
  })
)
export const groupSend = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bot-groups.send',
    method: 'bots.groups.send',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('group-sent', z.object({ message: BotGroupMessageSchema }))
  })
)
export const groupStop = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bot-groups.stop',
    method: 'bots.groups.stop',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'group-stopped',
      z.object({
        results: z.array(
          z.object({ ok: z.boolean(), refusal: z.object({ message: z.string() }).optional() })
        )
      })
    )
  })
)
export const groupNewThread = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bot-groups.new-thread',
    method: 'bots.groups.newThread',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'group-thread',
      z.object({ group: BotGroupSchema, threadId: z.string().min(1) })
    )
  })
)
/** A group's place among the Bots section's rows, as a drag on the desktop saves it. */
export const groupReorder = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bot-groups.reorder',
    method: 'bots.groups.reorder',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('group-reordered', z.object({ ok: z.literal(true) }))
  })
)
export const groupDelete = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bot-groups.delete',
    method: 'bots.groups.delete',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('group-deleted', z.object({}))
  })
)

/** What each bot is for, from its SOUL.md. */
export const botRoster = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bot-groups.roster',
    method: 'bots.roster',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'roster',
      z.object({
        bots: z.array(z.object({ id: z.string(), specialty: z.string().nullable() }))
      })
    )
  })
)

export async function sendGroupPost(
  client: Parameters<typeof groupSend.request>[0],
  post: Omit<Parameters<typeof groupSend.request>[1], 'followUps'> & {
    queueFollowUps: boolean | null
  }
) {
  const { images, queueFollowUps, ...fields } = post
  return groupSend.interpret(
    await groupSend.request(client, {
      ...fields,
      ...(queueFollowUps === null
        ? {}
        : { followUps: queueFollowUps ? ('queue' as const) : ('steer' as const) }),
      ...(images?.length ? { images } : {})
    })
  )
}
