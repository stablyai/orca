import { unsettledQueuedMessages } from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-queued-stop'
import * as coordination from '../../../bots/bot-provider-coordination'
import { beginBotSwitch } from '../../../bots/bot-switch-journal'
import { StaleBotSetupError, UncertainBotSwitchError } from '../../../bots/bot-controller-store'
import { structuredTargetSelectionsEqual } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { targets } from './bot-chat-target-list'
import { BotLaunchSchema } from '../../../../shared/bots/bot-launch'
import { randomUUID } from 'node:crypto'
import { isBotAgent } from '../../../../shared/bot-types'
import { BotChatTargets } from '../../../../shared/rpc-contract/bots-params'
import { SetTargetSelectionParams } from '../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-core-params'
import * as operations from '../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { filterSupportedSwitchOptions } from '../../../native-chat/agent-session-wire/operations/structured-agent-session-provider-handoff'
import { readAgentSessionRecordStore } from '../../orchestration/addressing/session-lineage/structured-session-lineage'
import { InvalidArgumentError, defineMethod, notShared, type RpcContext } from '../core'
import * as sessions from './structured-sessions/creation/structured-agent-session-gate'

export const BOT_CHAT_TARGETS = defineMethod({
  name: 'bots.chatTargets',
  ...notShared('workspace'),
  params: BotChatTargets,
  handler: async ({ change }, ctx) => {
    if (
      (ctx.caller?.kind !== 'local-cli' && ctx.caller?.kind !== 'desktop') ||
      (ctx.callerScope && ctx.callerScope.kind !== 'owner') ||
      ctx.plugin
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
    // The switch journal needs a durable directory rename, unavailable via Node on Windows.
    if (
      (change.scope === 'bot' && process.platform === 'win32') ||
      (change.resetEffort &&
        (ctx.caller.kind !== 'desktop' || change.scope !== 'bot' || change.effort))
    ) {
      return { id: change.sessionId, status: 'unsupported' }
    }
    // Local CLI transport also carries agent and trusted worker requests. A revision is not consent.
    if (ctx.caller.kind === 'local-cli') {
      const wholeBot = change.scope === 'bot'
      const row = targets(ctx).find((chat) => chat.id === change.sessionId)
      if (
        !row ||
        (wholeBot ? row.botRevision : row.revision) !== change.revision ||
        (wholeBot && row.scope !== 'home')
      ) {
        return { id: change.sessionId, status: 'stale' }
      }
      sessions.requireStructuredAgentAudience(ctx, change.agent)
      const approved = await ctx.runtime.confirmBotSwitch?.({
        bot: row.bot,
        name: row.name,
        session: row.id,
        wholeBot,
        agent: change.agent,
        model: change.model,
        effort: change.effort,
        signal: ctx.signal
      })
      if (!approved || ctx.signal?.aborted) {
        throw new InvalidArgumentError('Confirm the provider change in the local Orca window.')
      }
    }
    // Both paths re-read and validate the revision after the owner decides.
    const seat = targets(ctx, change.sessionId).find((row) => row.id === change.sessionId)
    if (!seat || (change.scope === 'bot' && seat.scope !== 'home')) {
      return { id: change.sessionId, status: 'stale' }
    }
    return coordination.withBotDefaults(ctx.runtime.bots, [seat.bot], () =>
      change.scope === 'bot' ? switchBot(ctx, change) : stageOne(ctx, change)
    )
  }
})
type Change = NonNullable<ReturnType<typeof BotChatTargets.parse>['change']>
async function switchBot(ctx: RpcContext, change: Change) {
  const { agent, model, effort, sessionId } = change
  const result = (status: string) => ({ status, id: sessionId })
  if (!isBotAgent(agent)) {
    return result('unsupported')
  }
  sessions.requireStructuredAgentAudience(ctx, agent)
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
  const homeId = bot?.chatSessionId
  const store = readAgentSessionRecordStore()
  if (!bot || !homeId || !store) {
    return result('stale')
  }
  const entries = rows.map((row) => {
    const before = store.getRecord(row.id)?.stagedTargetSelection ?? null
    const planned = coordination.planBotChatPick(row, before, change)
    return { session: row.id, provider: row.active, before, planned }
  })
  const host = sessions.requireStructuredSessionHost(ctx, sessionId)
  if (ctx.signal?.aborted) {
    return result('stale')
  }
  const batch = await beginBotSwitch(host.deps.store, bot.id, entries)
  if (!batch) {
    return result('busy')
  }
  const owner = batch.id
  let committed = false
  const revisions = new Map(rows.map((row) => [row.id, row.revision]))
  let retainedOptions = 0
  const apply = async () => {
    // Older explicit Home cards can still write their selection back to bot defaults.
    const { journal } = await host.conversation(home.id)
    // Check claimed submissions last, including the interval before account lookup finishes.
    if (
      (await unsettledQueuedMessages(journal)).some((card) => card.targetSelection) ||
      (await journal.reads.pendingSubmissions()).length > 0
    ) {
      return result('busy')
    }
    for (const [index, row] of rows.entries()) {
      const record = store.getRecord(row.id)
      if (!record) {
        return result('stale')
      }
      if (row.current.agent === agent) {
        if ((model && model !== row.current.model) || (effort && effort !== row.current.effort)) {
          retainedOptions++
        }
        const { before, planned } = entries[index]
        if (before && !before.botChatOnly && planned?.botChatOnly) {
          const read = () => targets(ctx, row.id, row)[0]
          const current = () => read()?.revision === row.revision
          const saved = await coordination.retainHomePick(host.deps.store, row.id, before, current)
          const after = read()
          if (!saved || !after || after.state !== 'idle') {
            return result('stale')
          }
          revisions.set(row.id, after.revision)
        }
        continue
      }
      if (
        row.active === agent &&
        ((model && model !== record.options?.model) ||
          (effort && effort !== record.options?.effort))
      ) {
        retainedOptions++
      }
      const r = await stageOne(
        ctx,
        {
          agent,
          ...(row.active === agent ? {} : { model, effort }),
          sessionId: row.id,
          revision: row.revision
        },
        owner,
        row
      )
      if (!('after' in r) || !r.after) {
        return result(r.status)
      }
      revisions.set(row.id, r.after.revision)
    }
    const latest = targets(ctx, undefined, home)
    if (
      ctx.signal?.aborted ||
      latest.length !== revisions.size ||
      new Set(latest.map((row) => row.id)).size !== revisions.size ||
      latest.some((row) => row.state !== 'idle' || revisions.get(row.id) !== row.revision)
    ) {
      return result('stale')
    }
    const choice = latest.find((c) => c.id === home.id)?.current
    if (!choice || choice.agent !== agent) {
      return result('stale')
    }
    const launch = coordination.botSwitchLaunch(bot, change, choice)
    if (launch && !BotLaunchSchema.safeParse(launch).success) {
      return result('unsupported')
    }
    const saved = await batch.save(() =>
      coordination.saveBotDefault(ctx.runtime.bots, bot, homeId, owner, agent, launch)
    )
    committed = saved.providerSwitchCommit === owner
    if (!committed || saved.agent !== agent || saved.chatSessionId !== bot.chatSessionId) {
      return result('stale')
    }
    const after = targets(ctx, home.id, home)[0]
    return { ...result('applied'), after, retainedOptions }
  }
  const outcome = await apply().catch((error: unknown) => {
    if (error instanceof UncertainBotSwitchError) {
      // Only the persisted marker on reopening can resolve an ambiguous double failure.
      console.warn('[bot-switch] preserving journal until restart', error)
      return result('recovery-required')
    }
    committed = ctx.runtime.bots
      .list()
      .some((b) => b.id === bot.id && b.providerSwitchCommit === owner)
    if (committed) {
      return { ...result('applied'), retainedOptions }
    }
    return result(error instanceof StaleBotSetupError ? 'stale' : 'unknown')
  })
  if (outcome.status === 'recovery-required') {
    return outcome
  }
  try {
    await batch.finish(committed, host.publishBotSwitchStatus)
    return outcome
  } catch {
    return result(committed ? 'committed-pending' : 'rollback-pending')
  }
}
async function stageOne(
  ctx: RpcContext,
  change: Change,
  switchOwner?: string,
  seat?: { bot: string; room?: string }
) {
  const { sessionId, revision, agent, model, effort } = change
  const read = () => targets(ctx, sessionId, seat)[0]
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
  const host = sessions.requireStructuredSessionHost(ctx, sessionId)
  sessions.requireStructuredAgentAudience(ctx, agent)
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
      clientOperationId: operations.createStructuredAgentSessionOperationId(
        randomUUID,
        host.deps.now?.()
      ),
      expectedRuntimeFence: before.fence,
      payloadFingerprint: operations.structuredAgentSessionPayloadFingerprint({
        method: 'agentSession.setTargetSelection',
        sessionId,
        fields: { targetSelection }
      })
    }
  })
  const expected = targetSelection
    ? coordination.botChatPick(before.scope, targetSelection)
    : undefined
  const result = await host.mutations.setTargetSelection(sessions.structuredCallerFor(ctx), {
    ...params,
    switchOwner,
    botChatOnly: before.scope === 'home',
    acceptCurrent: () => !ctx.signal?.aborted && read()?.revision === revision
  })
  if (!result.ok) {
    return {
      ...outcome(read()?.revision === revision ? 'failed' : 'stale'),
      code: result.refusal.code
    }
  }
  const after = read()
  const saved = readAgentSessionRecordStore()?.getRecord(sessionId)
  if (!saved || !structuredTargetSelectionsEqual(saved.stagedTargetSelection, expected)) {
    return outcome('unknown')
  }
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
