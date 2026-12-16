import { createHash, randomUUID } from 'node:crypto'
import type { Bot } from '../../../../shared/bot-types'
import { BotChatTargets } from '../../../../shared/rpc-contract/bots-params'
import { SetTargetSelectionParams } from '../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-core-params'
import {
  createStructuredAgentSessionOperationId,
  structuredAgentSessionPayloadFingerprint
} from '../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { filterSupportedSwitchOptions } from '../../../native-chat/agent-session-wire/operations/structured-agent-session-provider-handoff'
import { runtimeBotGroups } from '../../../bots/bot-group-runtime'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession
} from '../../orchestration/addressing/session-lineage/structured-session-lineage'
import { InvalidArgumentError, defineMethod, notShared, type RpcContext } from '../core'
import { readBotChatsNow } from './bots-chats'
import {
  requireStructuredSessionHost,
  requireStructuredAgentAudience,
  structuredCallerFor
} from './structured-sessions/creation/structured-agent-session-gate'

function targets({ runtime }: RpcContext, only?: string) {
  const store = readAgentSessionRecordStore()
  const bots = runtime.bots.list()
  function row(bot: Bot, id: string, scope: 'home' | 'side' | 'group', room?: string) {
    const live = resolveLineageRunningSession(store, id)
    if (live.kind !== 'here' || (only && only !== live.sessionId)) {
      return []
    }
    const { sessionId, record } = live
    if (scope === 'group' && sessionId !== id) {
      return []
    }
    const picked = record.stagedTargetSelection
    const options = picked ? picked.options : record.options
    const current = {
      agent: picked?.agent ?? record.provider,
      model: options?.model,
      effort: options?.effort
    }
    const state =
      bot.paused ||
      record.lastTurn?.state === 'open' ||
      record.conversationCommand ||
      record.ownerObservation.handoffStage ||
      record.ownerObservation.claimStatus === 'conflicted'
        ? 'busy'
        : 'idle'
    const fence = record.currentFence
    const revision = createHash('sha256')
      .update(
        JSON.stringify([
          sessionId,
          bot.id,
          bot.projectId,
          scope,
          room,
          record.provider,
          record.options,
          picked,
          fence,
          record.updatedAt,
          state
        ])
      )
      .digest('hex')
    return [
      {
        id: sessionId,
        bot: bot.id,
        name: bot.name,
        project: bot.projectId,
        scope,
        room,
        current,
        state,
        revision,
        fence,
        active: record.provider
      }
    ]
  }
  const chats = bots.flatMap((bot) =>
    readBotChatsNow(runtime, bot, null).flatMap((chat) =>
      chat.homeOf && chat.homeOf !== 'owner' ? [] : row(bot, chat.id, chat.home ? 'home' : 'side')
    )
  )
  for (const group of runtimeBotGroups(runtime).store.list()) {
    for (const thread of [group, ...(group.threads ?? [])]) {
      for (const member of thread.members) {
        const bot = bots.find((b) => b.id === member.botId)
        if (bot) {
          chats.push(...row(bot, member.sessionId, 'group', `${group.name} · ${thread.id}`))
        }
      }
    }
  }
  return chats
}

export const BOT_CHAT_TARGETS = defineMethod({
  name: 'bots.chatTargets',
  ...notShared('workspace'),
  params: BotChatTargets,
  handler: async ({ change }, ctx) => {
    if (
      ctx.caller?.kind !== 'local-cli' ||
      (ctx.callerScope && ctx.callerScope.kind !== 'owner') ||
      ctx.plugin ||
      ctx.structuredAgentCliSourceEvidence
    ) {
      throw new InvalidArgumentError('Use the local owner CLI to choose a bot chat provider.')
    }
    ctx.runtime.bots.assertEnabled()
    await ctx.runtime.ensureStructuredAgentSessionHost()
    if (!change) {
      return { chats: targets(ctx) }
    }
    const { sessionId, revision, agent, model, effort } = change
    const read = () => targets(ctx, sessionId)[0]
    const before = read()
    const outcome = (status: string) => ({ id: sessionId, status })
    if (!before || before.revision !== revision) {
      return outcome('stale')
    }
    if (before.state !== 'idle') {
      return outcome('busy')
    }
    if (before.current.agent === agent) {
      return outcome('unsupported')
    }
    const host = requireStructuredSessionHost(ctx, sessionId)
    requireStructuredAgentAudience(ctx, agent)
    const options = { ...(model ? { model } : {}), ...(effort ? { effort } : {}) }
    const targetSelection =
      agent === before.active ? null : { agent, ...(model || effort ? { options } : {}) }
    const accepted = targetSelection
      ? filterSupportedSwitchOptions(host.deps.agents, agent, options)
      : readAgentSessionRecordStore()?.getRecord(sessionId)?.options
    if ((model && accepted?.model !== model) || (effort && accepted?.effort !== effort)) {
      return outcome('unsupported')
    }
    const params = SetTargetSelectionParams.parse({
      targetSelection,
      envelope: {
        sessionId,
        clientOperationId: createStructuredAgentSessionOperationId(randomUUID, host.deps.now?.()),
        expectedRuntimeFence: before.fence,
        payloadFingerprint: structuredAgentSessionPayloadFingerprint({
          method: 'agentSession.setTargetSelection',
          sessionId,
          fields: { targetSelection }
        })
      }
    })
    const result = await host.mutations.setTargetSelection(structuredCallerFor(ctx), {
      ...params,
      acceptCurrent: () => read()?.revision === revision
    })
    if (!result.ok) {
      return {
        ...outcome(read()?.revision === revision ? 'failed' : 'stale'),
        code: result.refusal.code
      }
    }
    const after = read()
    if (
      !after ||
      after.current.agent !== agent ||
      (model && after.current.model !== model) ||
      (effort && after.current.effort !== effort)
    ) {
      return outcome('unknown')
    }
    return { ...outcome('applied'), after }
  }
})
