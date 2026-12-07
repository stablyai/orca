// Per-bot model inspection and overrides in group chat rooms.
import { randomUUID } from 'node:crypto'
import type { z } from 'zod'
import type { Bot } from '../../shared/bot-types'
import {
  botGroupRoom,
  type BotGroup,
  type BotGroupMember,
  type BotGroupModelsRead,
  type BotGroupSetModel
} from '../../shared/bots/bot-group'
import { computeAgentSessionPayloadFingerprint } from '../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { BotFailureError } from '../../shared/bots/bot-failure-copy'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { requireStructuredHost, startBotSession } from './bot-chat-session'
import { closeMemberChat } from './bot-mail-chat'
import { botHomeFolder, localBotHomeFilesystem, readBotHomeLaunch } from './bot-home'
import type { BotGroupRuntime } from './bot-group-runtime'
import type {
  BotGroupMemberModelInfo,
  BotGroupModelsResult,
  BotGroupSetModelResult
} from '../../shared/bots/bot-group-model-types'
import { resolveBotModelSeed } from './bot-start-options'

export type { BotGroupMemberModelInfo, BotGroupModelsResult, BotGroupSetModelResult }

async function resolveBotDefaults(
  bot: Bot,
  homeRecord: { provider: string; options?: Readonly<Record<string, string>> } | null | undefined
) {
  const botJsonLaunch = !bot.launch?.model
    ? await readBotHomeLaunch(localBotHomeFilesystem, botHomeFolder(bot))
    : undefined
  const homeSessionModel =
    !bot.launch?.model && !botJsonLaunch?.model && homeRecord?.provider === bot.agent
      ? homeRecord.options?.model?.trim() || undefined
      : undefined
  return { botJsonLaunch, homeSessionModel }
}

/** Per-bot model overrides currently recorded on a room's members. */
export function groupMemberModelOverrides(members: readonly BotGroupMember[]): Map<string, string> {
  return new Map(members.flatMap((member) => (member.model ? [[member.botId, member.model]] : [])))
}

/** One background native session per bot; if any fails to start, the others close. */
export async function startGroupMembers(
  groups: BotGroupRuntime,
  bots: readonly Bot[],
  modelOverrides?: ReadonlyMap<string, string>
): Promise<BotGroupMember[]> {
  const started = await Promise.allSettled(
    bots.map(async (bot) => {
      const modelOverride = modelOverrides?.get(bot.id)
      return {
        botId: bot.id,
        sessionId: await startBotSession(groups.runtime, bot, {
          sessionId: `bot-group-member-${randomUUID()}`,
          background: true,
          inheritChatDefault: true,
          ...(modelOverride ? { modelOverride } : {})
        }),
        ...(modelOverride ? { model: modelOverride } : {})
      }
    })
  )
  const members = started.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []))
  const failed = started.find((result) => result.status === 'rejected')
  if (failed) {
    await Promise.allSettled(members.map((member) => closeMemberChat(groups.runtime, member)))
    throw failed.reason
  }
  return members
}

/** Lists every local member's active model, override, and inheritance source in a group room. */
export async function listBotGroupModels(
  groups: BotGroupRuntime,
  input: z.infer<typeof BotGroupModelsRead>
): Promise<BotGroupModelsResult> {
  groups.runtime.bots.assertEnabled()
  const group = groups.store.get(input.groupId)
  const room = botGroupRoom(group, input.threadId)
  const bots = groups.runtime.bots.list()
  const settings = () => groups.runtime.requireStore().getSettings()
  const host = await requireStructuredHost(groups.runtime)
  const members: BotGroupMemberModelInfo[] = []
  for (const member of room.members) {
    const bot = bots.find((entry) => entry.id === member.botId)
    if (!bot) {
      continue
    }
    const homeRecord = bot.chatSessionId ? host.deps.store.getRecord(bot.chatSessionId) : undefined
    const { botJsonLaunch, homeSessionModel } = await resolveBotDefaults(bot, homeRecord)
    const botModel = bot.launch?.model ?? botJsonLaunch?.model ?? homeSessionModel ?? null
    const resolved = resolveBotModelSeed(settings, bot, {
      ...(member.model ? { modelOverride: member.model } : {}),
      ...(botJsonLaunch ? { botJsonLaunch } : {}),
      ...(homeSessionModel ? { homeSessionModel } : {}),
      inheritChatDefault: true
    })
    const sessionRecord = host.deps.store.getRecord(member.sessionId)
    const sessionModel = sessionRecord?.options?.model?.trim() || null
    const overrideModel = member.model ?? null
    const hasSessionDivergence =
      !overrideModel && sessionModel !== null && sessionModel !== resolved.model
    // Existing sessions without a saved model start on the agent's own default rather than re-reading new defaults.
    const existingWithoutModel = sessionRecord !== undefined && sessionModel === null
    members.push({
      botId: bot.id,
      botName: bot.name,
      agent: bot.agent,
      sessionId: member.sessionId,
      overrideModel,
      botModel,
      sessionModel,
      effectiveModel: existingWithoutModel ? null : (sessionModel ?? resolved.model),
      source: existingWithoutModel
        ? 'agent-default'
        : hasSessionDivergence
          ? 'group'
          : resolved.source
    })
  }
  return {
    groupId: group.id,
    groupName: group.name,
    threadId: input.threadId ?? null,
    members
  }
}

function updateRoomMemberModel(
  group: BotGroup,
  threadId: string | undefined,
  botId: string,
  model: string | null
): { group: BotGroup; member: BotGroupMember } {
  let updated: BotGroupMember | undefined
  const patch = (members: readonly BotGroupMember[]): BotGroupMember[] =>
    members.map((entry) => {
      if (entry.botId !== botId) {
        return entry
      }
      const { model: _previous, ...base } = entry
      const next: BotGroupMember = model !== null ? { ...base, model } : base
      updated = next
      return next
    })
  const nextGroup: BotGroup = threadId
    ? {
        ...group,
        threads: group.threads?.map((thread) =>
          thread.id === threadId ? { ...thread, members: patch(thread.members) } : thread
        )
      }
    : { ...group, members: patch(group.members) }
  if (!updated) {
    throw new Error('This bot is not a member of the group.')
  }
  return { group: nextGroup, member: updated }
}

/** Sets or clears (null) one bot's model override in an existing group room and updates its session. */
export function setBotGroupMemberModel(
  groups: BotGroupRuntime,
  input: z.infer<typeof BotGroupSetModel>
): Promise<BotGroupSetModelResult> {
  return runKeyedSerializedOperation(groups.queues, input.groupId, async () => {
    groups.runtime.bots.assertEnabled()
    const previous = groups.store.get(input.groupId)
    const room = botGroupRoom(previous, input.threadId)
    const member = room.members.find((entry) => entry.botId === input.botId)
    if (!member) {
      throw new Error('This bot is not a member of the group.')
    }
    const bot = groups.runtime.bots.list().find((entry) => entry.id === input.botId)
    if (!bot) {
      throw new BotFailureError('groupBotGone')
    }
    const host = await requireStructuredHost(groups.runtime)
    const settings = () => groups.runtime.requireStore().getSettings()
    const homeRecord = bot.chatSessionId ? host.deps.store.getRecord(bot.chatSessionId) : undefined
    const { botJsonLaunch, homeSessionModel } = await resolveBotDefaults(bot, homeRecord)
    const target = resolveBotModelSeed(settings, bot, {
      ...(input.model !== null ? { modelOverride: input.model } : {}),
      ...(botJsonLaunch ? { botJsonLaunch } : {}),
      ...(homeSessionModel ? { homeSessionModel } : {}),
      inheritChatDefault: true
    })
    if (target.model !== null) {
      const record = host.deps.store.requireWritableRecord(member.sessionId)
      const outcome = await host.setOption(
        { callerKey: `bot-group-model:${input.threadId ?? input.groupId}:${member.botId}` },
        {
          envelope: {
            sessionId: member.sessionId,
            clientOperationId: mintAgentSessionOperationId(Date.now()),
            expectedRuntimeFence: record.lease.runtimeFence,
            payloadFingerprint: computeAgentSessionPayloadFingerprint({
              method: 'agentSession.setOption',
              sessionId: member.sessionId,
              fields: { key: 'model', value: target.model }
            })
          },
          key: 'model',
          value: target.model
        }
      )
      if (!outcome.ok) {
        throw new Error(outcome.refusal.message)
      }
    } else {
      await host.serialize(member.sessionId, async () => {
        const record = host.deps.store.requireWritableRecord(member.sessionId)
        if (!record.options || !('model' in record.options)) {
          return
        }
        const { model: _clearedModel, ...rest } = record.options
        await host.deps.store.replaceSessionOptions({
          sessionId: member.sessionId,
          fence: record.lease.runtimeFence,
          options: rest,
          now: Date.now()
        })
        host.reads.publishStatus(member.sessionId)
      })
    }
    const updated = updateRoomMemberModel(previous, input.threadId, input.botId, input.model)
    groups.store.put(updated.group)
    groups.changed(input.groupId)
    return {
      group: botGroupRoom(updated.group, input.threadId),
      member: updated.member,
      effectiveModel: target.model,
      source: target.source
    }
  })
}
