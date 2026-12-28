import type { Bot } from '#shared/bot-types'
import { checkAgentLaunchModelPreferences } from '#shared/agent-launch/choices/agent-launch-model-preferences'
import type { AgentSessionModelCatalogResult } from '#shared/agent-session/agent-session-model-catalog-wire'
import {
  findCatalogModel,
  findCatalogOption,
  getAgentSessionOptionLaunchCatalog
} from '#shared/agent-session/options/agent-session-option-catalog'
import { agentSessionEffortLevels } from '#shared/agent-session/options/model-catalog/agent-session-effort-levels'
import { finishedListingIds } from '#shared/agent-session/options/model-catalog/structured-agent-session-listing-verified-ids'
import { CURSOR_CHAT_EFFORT_IDS } from '#shared/agent-session/options/catalog-providers/agent-session-option-catalog-gemini-cursor'
import { confirmsListedEffortAtSend } from '#shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import {
  matchListedModel,
  type ListedModelMatch
} from '../../native-chat/agent-model-catalog/listed-model-match'
import { OrchestrationError } from '../../runtime/orchestration/orchestration-error'
import { botStartOptions } from './bot-start-options'
import { supportedStructuredSeedOptions } from '../../runtime/agent-session/installation/structured-agent-runtime-metadata'

export function assertBotHandoffTarget(expected: Bot, current: Bot): void {
  if (
    current.agent !== expected.agent ||
    current.folderWorkspaceId !== expected.folderWorkspaceId ||
    current.folder !== expected.folder
  ) {
    throw new OrchestrationError(
      'invalid_argument',
      'The receiving bot changed its agent or workspace. Check its model IDs and resend the handoff.'
    )
  }
}

type LaunchSettings = Parameters<typeof botStartOptions>[0]

export async function botHandoffStartOptions(
  bot: Pick<Bot, 'agent' | 'launch'>,
  settings: LaunchSettings,
  requested: { model: string; effort?: string },
  readCatalog: () => Promise<AgentSessionModelCatalogResult | undefined>
): Promise<Record<string, string>> {
  const { agent } = bot
  const { model, effort } = requested
  const catalog = getAgentSessionOptionLaunchCatalog(agent)
  const checked = checkAgentLaunchModelPreferences({
    agent,
    surface: 'chat',
    model,
    effort,
    // The bot's structured launch is proven by its workspace's verified listing below.
    openCodeModelLaunchSupported: true
  })
  if ('refusal' in checked) {
    throw new OrchestrationError(checked.refusal.code, checked.refusal.message)
  }
  const listing = await readCatalog().catch(() => undefined)
  if (!listing || listing.origin === 'unknown' || !finishedListingIds(listing)) {
    throw new OrchestrationError(
      'capability_unsupported',
      `Cannot verify the model catalog for ${agent}. Refresh the model picker in the bot's workspace and try again. Nothing was sent.`
    )
  }
  const models = listing.models.filter((row) => !row.runningOnly)
  const match = (id: string): ListedModelMatch | null => {
    const exact = matchListedModel(agent, id, models)
    if (exact || agent !== 'opencode') {
      return exact
    }
    const hash = id.indexOf('#')
    const row = hash > 0 ? models.find((row) => row.id === id.slice(0, hash)) : undefined
    return row && hash < id.length - 1 ? { row, impliedEffort: id.slice(hash + 1) } : null
  }
  const target = match(model)
  if (!target) {
    throw new OrchestrationError(
      'invalid_argument',
      `Model "${model}" is not available for ${agent}. Run orca agent models --agent ${agent} to list model IDs.`
    )
  }
  const normalize = (level: string) =>
    agent === 'cursor' ? (CURSOR_CHAT_EFFORT_IDS.get(level) ?? level) : level
  const listedEfforts = agentSessionEffortLevels(target.row)
  const staticModel =
    catalog &&
    (findCatalogModel(catalog, model) ??
      findCatalogModel(catalog, target.row.id) ??
      (target.row.resolvedModel ? findCatalogModel(catalog, target.row.resolvedModel) : undefined))
  const staticEffort = findCatalogOption(staticModel ?? undefined, 'effort')
  const acceptsEffort = (level: string): boolean => {
    if (target.impliedEffort && normalize(target.impliedEffort) !== normalize(level)) {
      return false
    }
    if (listedEfforts) {
      return [...listedEfforts].some((listed) => normalize(listed) === normalize(level))
    }
    return (
      agent !== 'pi' &&
      !confirmsListedEffortAtSend(agent) &&
      staticEffort?.kind.type === 'select' &&
      staticEffort.kind.choices.some((choice) => normalize(choice.value) === normalize(level))
    )
  }
  const requestedEffort = effort ?? target.impliedEffort
  if (requestedEffort !== undefined && !acceptsEffort(requestedEffort)) {
    throw new OrchestrationError(
      'invalid_argument',
      `Model "${model}" on ${agent} does not list support for effort "${requestedEffort}". Choose an offered effort or omit it.`
    )
  }
  const { effort: savedEffort, fastMode, serviceTier } = botStartOptions(settings, bot, true)
  const carriedEffort =
    !target.impliedEffort && savedEffort && acceptsEffort(savedEffort) ? savedEffort : undefined
  const launchEffort = effort ?? carriedEffort
  const carriedFast =
    fastMode === 'true' && target.row.supportsFastMode !== true ? undefined : fastMode
  const launchFast = target.impliedFastMode ? 'true' : carriedFast
  const carriesTier =
    serviceTier === 'default' || target.row.serviceTiers?.some((tier) => tier.value === serviceTier)
  const launch = {
    model,
    ...(launchEffort ? { effort: launchEffort } : {}),
    ...(launchFast !== undefined ? { fastMode: launchFast } : {}),
    ...(serviceTier && carriesTier ? { serviceTier } : {})
  }
  const supported = supportedStructuredSeedOptions(agent, launch)
  if (supported.model !== model || (effort !== undefined && supported.effort !== effort)) {
    throw new OrchestrationError(
      'capability_unsupported',
      `${agent} cannot apply the requested launch options in Chat mode. Nothing was sent.`
    )
  }
  return supported
}
