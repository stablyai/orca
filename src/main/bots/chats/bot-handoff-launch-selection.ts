import type { Bot } from '#shared/bot-types'
import { checkAgentLaunchModelPreferences } from '#shared/agent-launch/choices/agent-launch-model-preferences'
import type { AgentSessionModelCatalogResult } from '#shared/agent-session/agent-session-model-catalog-wire'
import type { AgentSessionModelOption } from '#shared/agent-session/options/model-catalog/agent-session-model-option'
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
type VerifiedModelCatalog = Extract<
  AgentSessionModelCatalogResult,
  { origin: 'live-session' | 'probe' }
>
type CompatibleSavedHandoffOptions = {
  explicitEffort?: string
  impliedEffort?: string
  fastMode?: string
  serviceTier?: string
}

function matchHandoffModel(
  agent: string,
  id: string,
  models: readonly AgentSessionModelOption[]
): ListedModelMatch | null {
  const exact = matchListedModel(agent, id, models)
  if (exact || agent !== 'opencode') {
    return exact
  }
  const hash = id.indexOf('#')
  const row = hash > 0 ? models.find((model) => model.id === id.slice(0, hash)) : undefined
  return row && hash < id.length - 1 ? { row, impliedEffort: id.slice(hash + 1) } : null
}

function normalizeHandoffEffort(agent: string, level: string): string {
  return agent === 'cursor' ? (CURSOR_CHAT_EFFORT_IDS.get(level) ?? level) : level
}

function acceptsHandoffEffort(args: {
  agent: string
  target: ListedModelMatch
  listedEfforts: ReadonlySet<string> | null
  staticEffort: ReturnType<typeof findCatalogOption>
  level: string
  allowImpliedOverride?: boolean
}): boolean {
  const { agent, target, listedEfforts, staticEffort, level, allowImpliedOverride = false } = args
  if (
    !allowImpliedOverride &&
    target.impliedEffort &&
    normalizeHandoffEffort(agent, target.impliedEffort) !== normalizeHandoffEffort(agent, level)
  ) {
    return false
  }
  if (listedEfforts) {
    return [...listedEfforts].some(
      (listed) => normalizeHandoffEffort(agent, listed) === normalizeHandoffEffort(agent, level)
    )
  }
  return (
    agent !== 'pi' &&
    !confirmsListedEffortAtSend(agent) &&
    staticEffort?.kind.type === 'select' &&
    staticEffort.kind.choices.some(
      (choice) =>
        normalizeHandoffEffort(agent, choice.value) === normalizeHandoffEffort(agent, level)
    )
  )
}

function compatibleSavedHandoffOptions(args: {
  agent: string
  settings: LaunchSettings
  bot: Pick<Bot, 'agent' | 'launch'>
  target: ListedModelMatch
  listing: VerifiedModelCatalog
  models: readonly AgentSessionModelOption[]
  listedEfforts: ReadonlySet<string> | null
  staticEffort: ReturnType<typeof findCatalogOption>
}): CompatibleSavedHandoffOptions {
  const { agent, settings, bot, target, listing, models, listedEfforts, staticEffort } = args
  const saved = botStartOptions(settings, bot, true)
  const savedModel =
    saved.model ??
    (listing.listingNamesConfiguredModel ? models.find((row) => row.isDefault)?.id : undefined)
  const savedTarget = savedModel ? matchHandoffModel(agent, savedModel, models) : null
  const sameModel =
    savedTarget !== null &&
    (savedTarget.row.resolvedModel ?? savedTarget.row.id) ===
      (target.row.resolvedModel ?? target.row.id)
  const { effort: savedEffort, fastMode, serviceTier } = saved
  const carriedExplicitEffort =
    savedEffort &&
    acceptsHandoffEffort({
      agent,
      target,
      listedEfforts,
      staticEffort,
      level: savedEffort,
      allowImpliedOverride: agent === 'cursor'
    })
      ? savedEffort
      : undefined
  const carriedImpliedEffort =
    !target.impliedEffort &&
    sameModel &&
    savedTarget?.impliedEffort &&
    acceptsHandoffEffort({
      agent,
      target,
      listedEfforts,
      staticEffort,
      level: savedTarget.impliedEffort
    })
      ? savedTarget.impliedEffort
      : undefined
  const carriedFast =
    fastMode === 'true' && target.row.supportsFastMode !== true ? undefined : fastMode
  const carriesTier =
    serviceTier === 'default' || target.row.serviceTiers?.some((tier) => tier.value === serviceTier)
  return {
    ...(carriedExplicitEffort ? { explicitEffort: carriedExplicitEffort } : {}),
    ...(carriedImpliedEffort ? { impliedEffort: carriedImpliedEffort } : {}),
    ...(carriedFast !== undefined ? { fastMode: carriedFast } : {}),
    ...(serviceTier && carriesTier ? { serviceTier } : {})
  }
}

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
  const target = matchHandoffModel(agent, model, models)
  if (!target) {
    throw new OrchestrationError(
      'invalid_argument',
      `Model "${model}" is not available for ${agent}. Run orca agent models --agent ${agent} to list model IDs.`
    )
  }
  if (effort !== undefined && agent === 'opencode' && model.includes('#')) {
    throw new OrchestrationError(
      'invalid_argument',
      'Cannot combine --effort with an OpenCode model that already includes a #variant.'
    )
  }
  const listedEfforts = agentSessionEffortLevels(target.row)
  const staticModel =
    catalog &&
    (findCatalogModel(catalog, model) ??
      findCatalogModel(catalog, target.row.id) ??
      (target.row.resolvedModel ? findCatalogModel(catalog, target.row.resolvedModel) : undefined))
  const staticEffort = findCatalogOption(staticModel ?? undefined, 'effort')
  if (target.impliedFastMode && target.row.supportsFastMode !== true) {
    throw new OrchestrationError(
      'invalid_argument',
      `Model "${model}" on ${agent} does not list support for Fast mode. Choose an offered model variant or omit Fast mode.`
    )
  }
  const savedOptions = compatibleSavedHandoffOptions({
    agent,
    settings,
    bot,
    target,
    listing,
    models,
    listedEfforts,
    staticEffort
  })
  let launchEffort: string | undefined
  let explicitLaunchEffort = false
  if (effort !== undefined) {
    if (
      !acceptsHandoffEffort({
        agent,
        target,
        listedEfforts,
        staticEffort,
        level: effort,
        allowImpliedOverride: agent === 'cursor'
      })
    ) {
      throw new OrchestrationError(
        'invalid_argument',
        `Model "${model}" on ${agent} does not list support for effort "${effort}". Choose an offered effort or omit it.`
      )
    }
    launchEffort = effort
    explicitLaunchEffort = true
  } else if (savedOptions.explicitEffort !== undefined) {
    if (
      !target.impliedEffort ||
      normalizeHandoffEffort(agent, target.impliedEffort) !==
        normalizeHandoffEffort(agent, savedOptions.explicitEffort)
    ) {
      launchEffort = savedOptions.explicitEffort
      explicitLaunchEffort = true
    }
  } else if (target.impliedEffort !== undefined) {
    if (
      !acceptsHandoffEffort({
        agent,
        target,
        listedEfforts,
        staticEffort,
        level: target.impliedEffort
      })
    ) {
      throw new OrchestrationError(
        'invalid_argument',
        `Model "${model}" on ${agent} does not list support for effort "${target.impliedEffort}". Choose an offered effort or omit it.`
      )
    }
  } else if (savedOptions.impliedEffort !== undefined) {
    launchEffort = savedOptions.impliedEffort
  }
  // Cursor aliases bake effort into the id, so an overriding effort must use the base row.
  const launchModel =
    agent === 'cursor' &&
    target.impliedEffort &&
    explicitLaunchEffort &&
    launchEffort &&
    normalizeHandoffEffort(agent, target.impliedEffort) !==
      normalizeHandoffEffort(agent, launchEffort)
      ? target.row.id
      : model
  const launchFast = target.impliedFastMode ? 'true' : savedOptions.fastMode
  const launch = {
    model: launchModel,
    ...(launchEffort ? { effort: launchEffort } : {}),
    ...(launchFast !== undefined ? { fastMode: launchFast } : {}),
    ...(savedOptions.serviceTier ? { serviceTier: savedOptions.serviceTier } : {})
  }
  const supported = supportedStructuredSeedOptions(agent, launch)
  if (supported.model !== launchModel || (effort !== undefined && supported.effort !== effort)) {
    throw new OrchestrationError(
      'capability_unsupported',
      `${agent} cannot apply the requested launch options in Chat mode. Nothing was sent.`
    )
  }
  return supported
}
