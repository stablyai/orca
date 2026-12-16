import { targets } from './bot-chat-target-list'
import { BotLaunchSchema } from '../../../../shared/bots/bot-launch'
import { randomUUID } from 'node:crypto'
import { isBotAgent } from '../../../../shared/bot-types'
import { BotChatTargets } from '../../../../shared/rpc-contract/bots-params'
import { SetTargetSelectionParams } from '../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-core-params'
import {
  createStructuredAgentSessionOperationId,
  structuredAgentSessionPayloadFingerprint
} from '../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { filterSupportedSwitchOptions } from '../../../native-chat/agent-session-wire/operations/structured-agent-session-provider-handoff'
import { readAgentSessionRecordStore } from '../../orchestration/addressing/session-lineage/structured-session-lineage'
import { InvalidArgumentError, defineMethod, notShared, type RpcContext } from '../core'
import {
  requireStructuredSessionHost,
  requireStructuredAgentAudience,
  structuredCallerFor
} from './structured-sessions/creation/structured-agent-session-gate'

export const BOT_CHAT_TARGETS = defineMethod({
  name: 'bots.chatTargets',
  ...notShared('workspace'),
  params: BotChatTargets,
  handler: async ({ change }, ctx) => {
    if (
      (ctx.caller?.kind !== 'local-cli' && ctx.caller?.kind !== 'desktop') ||
      (ctx.callerScope && ctx.callerScope.kind !== 'owner') ||
      ctx.plugin ||
      ctx.structuredAgentCliSourceEvidence
    ) {
      throw new InvalidArgumentError(
        'Use the local owner desktop or CLI to choose a bot chat provider.'
      )
    }
    ctx.runtime.bots.assertEnabled()
    await ctx.runtime.ensureStructuredAgentSessionHost()
    if (!change) {
      return { chats: targets(ctx) }
    }
    if (change.scope !== 'bot') {
      return stageOne(ctx, change)
    }
    return switchBot(ctx, change)
  }
})
type Change = {
  sessionId: string
  revision: string
  agent: string
  model?: string
  effort?: string
}
type Row = ReturnType<typeof targets>[number]
async function switchBot(ctx: RpcContext, change: Change) {
  const { agent, model, effort, sessionId } = change
  const result = (status: string) => ({ status, id: sessionId })
  if (!isBotAgent(agent)) {
    return result('unsupported')
  }
  requireStructuredAgentAudience(ctx, agent)
  const all = targets(ctx)
  const home = all.find((c) => c.id === sessionId && c.scope === 'home')
  if (!home || home.botRevision !== change.revision) {
    return result('stale')
  }
  const rows = all.filter((c) => c.bot === home.bot)
  if (rows.some((c) => c.state !== 'idle')) {
    return result('busy')
  }
  if (new Set(rows.map((c) => c.id)).size !== rows.length) {
    return result('unsupported')
  }
  const bot = ctx.runtime.bots.list().find((b) => b.id === home.bot)
  if (!bot?.chatSessionId) {
    return result('stale')
  }
  const done: { before: Row; after: Row }[] = []
  async function rollback(status: string) {
    for (const { before, after } of done.toReversed()) {
      try {
        const r = await stageOne(ctx, {
          sessionId: after.id,
          revision: after.revision,
          ...before.current
        })
        if (r.status !== 'applied') {
          status = 'unknown'
        }
      } catch {
        status = 'unknown'
      }
    }
    return result(status)
  }
  try {
    for (const row of rows) {
      if (
        row.current.agent === agent &&
        (!model || model === row.current.model) &&
        (!effort || effort === row.current.effort)
      ) {
        continue
      }
      const r = await stageOne(ctx, { ...change, sessionId: row.id, revision: row.revision })
      if (!('after' in r) || !r.after) {
        return await rollback(r.status)
      }
      done.push({ before: row, after: r.after })
    }
    const latest = targets(ctx).filter((c) => c.bot === bot.id)
    if (
      latest.length !== rows.length ||
      rows.some(
        (row) =>
          !latest.some(
            (c) =>
              c.id === row.id &&
              c.revision ===
                (done.find((d) => d.before.id === row.id)?.after.revision ?? row.revision)
          )
      )
    ) {
      return await rollback('stale')
    }
    const choice = latest.find((c) => c.id === home.id)?.current
    if (!choice || choice.agent !== agent) {
      return await rollback('stale')
    }
    const launch =
      choice.model || choice.effort
        ? { model: choice.model, options: choice.effort ? { effort: choice.effort } : undefined }
        : null
    if (launch && !BotLaunchSchema.safeParse(launch).success) {
      return await rollback('unsupported')
    }
    const previous = ctx.runtime.bots.list().find((b) => b.id === home.bot)
    if (
      !previous ||
      previous.agent !== bot.agent ||
      JSON.stringify(previous.launch) !== JSON.stringify(bot.launch) ||
      previous.chatSessionId !== bot.chatSessionId
    ) {
      return await rollback('stale')
    }
    const saved = await ctx.runtime.bots.setHome(
      bot.id,
      'owner',
      { sessionId: bot.chatSessionId, agent, onlyIfSameHomeRoot: (id) => id },
      { agent, launch }
    )
    if (saved.agent !== agent || saved.chatSessionId !== bot.chatSessionId) {
      return await rollback('stale')
    }
    const after = targets(ctx).find((c) => c.id === home.id)
    return after && after.defaults.agent === agent
      ? { ...result('applied'), after }
      : result('unknown')
  } catch {
    return rollback('unknown')
  }
}
async function stageOne(ctx: RpcContext, change: Change) {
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
  if (before.current.agent === agent && before.active === agent) {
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
