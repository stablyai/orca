import type { AutomationBotTarget } from '#shared/automation-bot-target'
import type { Automation } from '#shared/automations/automation-definition'
import type { ReadonlyAutomationRun } from '#shared/automations/history/automation-run'
import type { AutomationListResult } from '#shared/automations/ownership/automation-list-scope'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import {
  archiveEndedOnceWaits,
  type OnceWaitArchiveBatchEntry
} from '../../../../automations/once-wait-archive-host'
import { LOOK_AROUND_REFUSAL } from '../../../../bots/bot-look-around-policy'
import { withoutWslMoveHostHeldAutomations } from '../../../../persistence/moving-wsl-projects/quiescence/wsl-move-host-held-automations'
import type { AutomationBatchUpdateResult } from '../../../../persistence/scheduling-automations/automation-definition-update'
import { InvalidArgumentError, type RpcContext } from '../../core'
import { whoChanges } from './runs-in-caller-chat'

function botTargetAuthKey(bot: AutomationBotTarget | undefined): string {
  if (!bot) {
    return 'project'
  }
  const isFor = bot.isFor
  const who = !isFor
    ? null
    : isFor.kind === 'owner'
      ? ['owner']
      : isFor.kind === 'unknown'
        ? ['unknown', Boolean(isFor.notOwner)]
        : [
            'person',
            isFor.source,
            isFor.workspaceId ?? null,
            isFor.userId,
            isFor.viaAccount ?? null,
            isFor.role ?? null,
            Boolean(isFor.relayed)
          ]
  return JSON.stringify([bot.botId, bot.home ?? null, who])
}

export type ArchiveEndedWaitsRpcDeps = {
  listForScope: () => AutomationListResult
  listRunsByAutomation: (
    ids: readonly string[]
  ) => ReadonlyMap<string, readonly ReadonlyAutomationRun[]>
  updateMany: (
    entries: readonly OnceWaitArchiveBatchEntry[]
  ) => Promise<AutomationBatchUpdateResult[]>
  isLookAroundCaller: (caller: string) => boolean
  assertCallerMayArchive: (bot: AutomationBotTarget | undefined) => Promise<void>
}

function filterAuthorizedFreshCandidates(input: {
  automations: readonly Automation[]
  authorizedIds: ReadonlySet<string>
  checkedTargets: ReadonlySet<string>
  botId?: string
}): { candidates: Automation[]; skippedUnchecked: number } {
  const candidates: Automation[] = []
  let skippedUnchecked = 0
  for (const entry of input.automations) {
    if (!input.authorizedIds.has(entry.id)) {
      continue
    }
    if (input.botId !== undefined && entry.bot?.botId !== input.botId) {
      continue
    }
    if (!input.checkedTargets.has(botTargetAuthKey(entry.bot))) {
      skippedUnchecked += 1
      continue
    }
    candidates.push(entry)
  }
  return { candidates, skippedUnchecked }
}

export async function runArchiveEndedWaits(input: {
  params: { botId?: string; automationIds?: string[]; callerSessionId?: string }
  caller: string | undefined
  userDataPath: () => string
  deps: ArchiveEndedWaitsRpcDeps
}): Promise<RpcResultByMethod['automation.archiveEndedWaits']> {
  const { params, caller, userDataPath, deps } = input
  if (caller && deps.isLookAroundCaller(caller)) {
    throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
  }
  const all = withoutWslMoveHostHeldAutomations(deps.listForScope(), userDataPath)
  const requestedIds = params.automationIds ? new Set(params.automationIds) : null
  const candidates = all.automations.filter((entry) => {
    if (params.botId !== undefined && entry.bot?.botId !== params.botId) {
      return false
    }
    return requestedIds === null || requestedIds.has(entry.id)
  })
  if (candidates.length === 0) {
    const fallbackTarget: AutomationBotTarget | undefined =
      params.botId !== undefined
        ? { botId: params.botId, runsIn: 'chat', resultsTo: 'none' }
        : undefined
    await deps.assertCallerMayArchive(fallbackTarget)
    return { archivedIds: [], archivedCount: 0, preservedCount: 0, failedIds: [], failedCount: 0 }
  }
  const checkedTargets = new Set<string>()
  for (const candidate of candidates) {
    const key = botTargetAuthKey(candidate.bot)
    if (checkedTargets.has(key)) {
      continue
    }
    await deps.assertCallerMayArchive(candidate.bot)
    checkedTargets.add(key)
  }
  // Reread live stored records after awaited authorization so concurrently re-enabled waits are skipped.
  const freshAll = withoutWslMoveHostHeldAutomations(deps.listForScope(), userDataPath)
  const { candidates: freshCandidates, skippedUnchecked } = filterAuthorizedFreshCandidates({
    automations: freshAll.automations,
    authorizedIds: new Set(candidates.map((entry) => entry.id)),
    checkedTargets,
    botId: params.botId
  })
  const result = await archiveEndedOnceWaits({
    automations: freshCandidates,
    listRunsByAutomation: deps.listRunsByAutomation,
    updateMany: deps.updateMany,
    botId: params.botId,
    automationIds: params.automationIds
  })
  return skippedUnchecked > 0
    ? { ...result, preservedCount: result.preservedCount + skippedUnchecked }
    : result
}

export function handleArchiveEndedWaits(input: {
  params: { botId?: string; automationIds?: string[]; callerSessionId?: string }
  context: RpcContext
  caller: string | undefined
  userDataPath: () => string
}): Promise<RpcResultByMethod['automation.archiveEndedWaits']> {
  const { params, context, caller, userDataPath } = input
  return runArchiveEndedWaits({
    params,
    caller,
    userDataPath,
    deps: {
      listForScope: () => context.runtime.parts.commands.automations.listForScope(),
      listRunsByAutomation: (ids) =>
        context.runtime.parts.commands.automations.listRunsByAutomation(ids),
      updateMany: (entries) => context.runtime.parts.commands.automations.updateMany(entries),
      isLookAroundCaller: (sessionId) =>
        Boolean(context.runtime.parts.bots.lookAround?.botOfLook(sessionId)),
      assertCallerMayArchive: async (bot) => {
        await whoChanges(context, caller, bot, 'archive ended waits.')
      }
    }
  })
}
