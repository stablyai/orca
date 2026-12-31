import type { AutomationBotTarget } from '#shared/automation-bot-target'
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
    ? ''
    : isFor.kind === 'owner'
      ? 'owner'
      : isFor.kind === 'unknown'
        ? `unknown:${isFor.notOwner ? 'not-owner' : ''}`
        : `${isFor.source}:${isFor.workspaceId ?? ''}:${isFor.userId}:${isFor.relayed ? 'r' : ''}`
  return `${bot.botId}|${bot.home ?? ''}|${who}`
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
    return { archivedIds: [], archivedCount: 0, preservedCount: 0 }
  }
  const checkedTargets = new Set<string>()
  for (const candidate of candidates) {
    const key = botTargetAuthKey(candidate.bot)
    if (checkedTargets.has(key)) {
      continue
    }
    checkedTargets.add(key)
    await deps.assertCallerMayArchive(candidate.bot)
  }
  return archiveEndedOnceWaits({
    automations: candidates,
    listRunsByAutomation: deps.listRunsByAutomation,
    updateMany: deps.updateMany,
    botId: params.botId,
    automationIds: params.automationIds
  })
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
