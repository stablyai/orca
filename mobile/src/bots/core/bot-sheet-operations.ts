import * as z from 'zod'
import { BotActivityViewSchema, type BotActivityView } from '#shared/bots/work/bot-activity-schema'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import { phoneBotReply, type PhoneBot } from './host-bots-operations'
import { BotDeletePlanSchema, type BotDeletePlan } from '#shared/bots/deletion/bot-delete-plan'
import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { botMemberSource, type BotMember } from '#shared/bot-types'

export type SheetBot = PhoneBot

export const botUpdate = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.update',
    method: 'bots.update',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('sheet-bot-updated', phoneBotReply)
  })
)

/** A teammate's change to one place the shared bot is in. */
export const botConnectionSet = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.connection.set',
    method: 'bots.connection.set',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('bot-connection-set', phoneBotReply)
  })
)

export const botAvatarUpload = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.avatar.upload',
    method: 'bots.avatar.upload',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('bot-avatar-uploaded', phoneBotReply)
  })
)

/** `confirmed` is the `readBotDeletePlan` answer the person said yes to; `changed` is a newer one, with
 *  nothing deleted. */
export const botDelete = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.delete',
    method: 'bots.delete',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'bot-deleted',
      z.looseObject({
        deleted: z.boolean(),
        changed: BotDeletePlanSchema.optional(),
        copiesLeft: z.array(z.string()).optional()
      })
    )
  })
)

const botDeletePlan = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.delete-plan',
    method: 'bots.deletePlan',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('bot-delete-plan', BotDeletePlanSchema)
  })
)

/** What a whole delete will do; null on a host that only knows how to keep the folder and chats. */
export async function readBotDeletePlan(
  client: RpcClient,
  botId: string
): Promise<BotDeletePlan | null> {
  const response = await botDeletePlan.request(client, { botId }, { failWhenDisconnected: true })
  // Older hosts refuse the phone in these words; any other refusal doesn't mean the chats stay.
  return !response.ok &&
    (isMethodMissing(response.error, HOSTS_BEFORE.v1_4_330) ||
      response.error.message === "Method 'bots.deletePlan' is not available to mobile clients")
    ? null
    : botDeletePlan.interpret(response)
}

/** A New bot from the phone; the host speaks first in its Home Chat, as for one made on the desktop. */
export const botCreate = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.create',
    method: 'bots.create',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('bot-created', phoneBotReply)
  })
)

export const botSessionStart = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.session-start',
    method: 'bots.session.start',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('bot-session-started', z.looseObject({ sessionId: z.string().min(1) }))
  })
)

/** Sends a new bot's setup again; the host answers a repeat of the same send with the first. */
export const botKickoffRetry = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.kickoff-retry',
    method: 'bots.kickoff.retry',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('bot-kickoff-retried', z.looseObject({}))
  })
)

/** A fresh Home Chat for the bot; its old conversation stays in its chats. */
export const botHomeChatReset = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.chat-reset',
    method: 'bots.chat.reset',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('bot-chat-reset', z.looseObject({ sessionId: z.string().min(1) }))
  })
)

/** Sends a wait's run that couldn't start into its chat, once ever; the host refuses a second. */
export const botRunSendAgain = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.send-run-again',
    method: 'bots.sendRunAgain',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('bot-run-sent-again', z.looseObject({ sessionId: z.string().min(1) }))
  })
)

export type SheetActivity = BotActivityView
export const botActivityRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.activity-or-skip',
    method: 'bots.activity',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('bot-activity', z.looseObject({ activity: BotActivityViewSchema }))
  })
)

/** The update that stops one person asking the bot. */
export function memberRemoval(member: BotMember) {
  return {
    removeMember: {
      id: member.id,
      source: botMemberSource(member),
      ...(member.workspaceId ? { workspaceId: member.workspaceId } : {})
    }
  }
}

/** Takes each person off with its own removeMember, which every host applies to its current roster (a stale roster would restore someone revoked elsewhere), then saves `updates`; stops at the first failed save. */
export async function saveRemovingMembers<U extends object>(
  save: (updates: U | ReturnType<typeof memberRemoval>) => Promise<boolean>,
  members: readonly BotMember[],
  updates: U
): Promise<boolean> {
  for (const member of members) {
    if (!(await save(memberRemoval(member)))) {
      return false
    }
  }
  return save(updates)
}
