import type { BotAgent } from '../../shared/bot-types'
import { BotLaunchSchema, type BotLaunch } from '../../shared/bots/bot-launch'
import type { AgentSessionModelCatalogResult } from '../../shared/agent-session/agent-session-wire'
import { structuredModelEfforts } from '../../shared/agent-session/options/model-catalog/structured-agent-session-discovered-model'
import { confirmsListedEffortAtSend } from '../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import {
  findCatalogModel,
  getAgentSessionOptionLaunchCatalog
} from '../../shared/agent-session/options/agent-session-option-catalog'
import type {
  AgentSessionOptionCatalog,
  CatalogOption
} from '../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-types'
import {
  isAntigravityLeveledModel,
  parseAntigravityLevelModelId
} from '../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'
import { CURSOR_CHAT_EFFORT_IDS } from '../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-gemini-cursor'
import { piModelOptionIdRefusal } from '../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-pi'
import { explicitStructuredLaunchSeedOptions } from '../../shared/native-chat/input/session-options/native-chat-session-option-defaults'
import { matchListedModel } from '../native-chat/agent-model-catalog/listed-model-match'
import { structuredAgentRuntimeMetadata } from '../runtime/agent-session/installation/structured-agent-runtime-metadata'
import { InvalidArgumentError } from '../runtime/rpc/core'

export type ListedCatalog = Extract<
  AgentSessionModelCatalogResult,
  { origin: 'live-session' | 'probe' }
>
export type CatalogContext =
  | { kind: 'none' }
  | { kind: 'live'; catalogAgent: string; catalog: ListedCatalog; verifiedIds: readonly string[] }
  | { kind: 'static'; catalogAgent: string; staticCatalog: AgentSessionOptionCatalog }
  | { kind: 'uncatalogued'; catalogAgent: string }

const fail = (message: string): never => {
  throw new InvalidArgumentError(message)
}

const effortMatches = (agent: string, effort: string, supported: readonly string[]) =>
  supported.includes(effort) ||
  (agent === 'cursor' &&
    CURSOR_CHAT_EFFORT_IDS.has(effort) &&
    supported.includes(CURSOR_CHAT_EFFORT_IDS.get(effort)!))

const staticAllows = (opt: CatalogOption, value: string) =>
  opt.kind.type === 'boolean' ||
  opt.kind.choices.length === 0 ||
  opt.kind.choices.some((c) => c.value === value)

function unlistedError(
  agent: BotAgent,
  requested: string,
  models: readonly { id: string; label: string }[],
  cmdHint: boolean
): string {
  const needle = requested.trim().toLowerCase()
  const hit = models.find(
    (m) =>
      m.label
        .replace(/ \(default\)$/, '')
        .trim()
        .toLowerCase() === needle
  )
  const sample = models.slice(0, 5).map((m) => m.id)
  return [
    `Model "${requested}" is not available for ${agent} on this host.`,
    needle === 'default' ? 'Use --model default (or launch: null) to reset to defaults.' : '',
    hit ? `Did you mean "${hit.id}" (${hit.label})?` : '',
    sample.length
      ? `Valid model IDs include: ${sample.join(', ')}${models.length > sample.length ? ', ...' : ''}.`
      : '',
    cmdHint ? `Run \`orca agent models --agent ${agent}\` to list all valid IDs.` : ''
  ]
    .filter(Boolean)
    .join(' ')
}

export function reconcileCarriedOptions(
  agent: BotAgent,
  modelId: string,
  carried: Readonly<Record<string, string>>,
  ctx: CatalogContext
): Record<string, string> {
  if (isAntigravityLeveledModel(agent, modelId)) {
    return {}
  }
  const def = structuredAgentRuntimeMetadata(agent)?.definition
  const accepts = (key: string) => !def || def.restingOptions.acceptsKey(key)
  if (ctx.kind === 'live') {
    const row = matchListedModel(
      ctx.catalogAgent,
      modelId,
      ctx.catalog.models,
      ctx.verifiedIds
    )?.row
    if (!row) {
      return {}
    }
    const efforts = structuredModelEfforts(row).map((c) => c.value)
    const unconfirmed =
      row.effortsKnown === false &&
      (confirmsListedEffortAtSend(ctx.catalogAgent) || ctx.catalogAgent === 'pi')
    const fastOk = ctx.catalog.fastModeSupport?.supported !== false && row.supportsFastMode === true
    return Object.fromEntries(
      Object.entries(carried).filter(([k, v]) =>
        !accepts(k)
          ? false
          : k === 'effort'
            ? !unconfirmed && efforts.length > 0 && effortMatches(ctx.catalogAgent, v, efforts)
            : k === 'fastMode'
              ? v === 'true' && fastOk
              : k === 'serviceTier'
                ? Boolean(
                    row.serviceTiers?.length &&
                    (v === 'default' || row.serviceTiers.some((t) => t.value === v))
                  )
                : true
      )
    )
  }
  if (ctx.kind === 'static') {
    const offered =
      findCatalogModel(ctx.staticCatalog, modelId)?.options ??
      ctx.staticCatalog.unknownModelOptions ??
      []
    return Object.fromEntries(
      Object.entries(carried).filter(([k, v]) => {
        const opt = offered.find((entry) => entry.id === k)
        return Boolean(opt && accepts(k) && staticAllows(opt, v))
      })
    )
  }
  return Object.fromEntries(Object.entries(carried).filter(([k]) => accepts(k)))
}

function validateLiveLaunch(
  agent: BotAgent,
  launch: BotLaunch,
  ctx: Extract<CatalogContext, { kind: 'live' }>,
  settings: Parameters<typeof explicitStructuredLaunchSeedOptions>[0]
): void {
  const { catalogAgent, catalog, verifiedIds } = ctx
  const match = (id: string) => matchListedModel(catalogAgent, id, catalog.models, verifiedIds)?.row
  const defaultId = explicitStructuredLaunchSeedOptions(settings, agent)?.model
  const row =
    launch.model !== undefined
      ? (match(launch.model) ?? fail(unlistedError(agent, launch.model, catalog.models, true)))
      : ((defaultId ? match(defaultId) : undefined) ?? catalog.models.find((m) => m.isDefault))
  const label = launch.model ?? row?.id ?? 'default'
  const effort = launch.options?.effort
  if (effort !== undefined) {
    const fallbackOpt = row
      ? undefined
      : getAgentSessionOptionLaunchCatalog(catalogAgent)?.unknownModelOptions?.find(
          (o) => o.id === 'effort'
        )
    const offered = row
      ? structuredModelEfforts(row).map((c) => c.value)
      : fallbackOpt?.kind.type === 'select'
        ? fallbackOpt.kind.choices.map((c) => c.value)
        : []
    if (
      row?.effortsKnown === false &&
      (confirmsListedEffortAtSend(catalogAgent) || catalogAgent === 'pi' || !offered.length)
    ) {
      fail(
        `Reasoning effort for model "${label}" on ${agent} could not be confirmed by the host catalog.`
      )
    }
    if (!offered.length) {
      fail(
        row
          ? `Model "${label}" on ${agent} does not support reasoning effort.`
          : `Cannot verify effort "${effort}" for ${agent} without a default model; pass --model as well.`
      )
    }
    if (!effortMatches(catalogAgent, effort, offered)) {
      fail(
        `Model "${label}" on ${agent} does not support effort "${effort}". Supported efforts: ${offered.join(', ')}.`
      )
    }
  }
  if (
    launch.options?.fastMode === 'true' &&
    (catalog.fastModeSupport?.supported === false || row?.supportsFastMode === false)
  ) {
    fail(`Model "${label}" on ${agent} does not support fastMode.`)
  }
  const tier = launch.options?.serviceTier
  if (
    tier !== undefined &&
    row &&
    tier !== 'default' &&
    !row.serviceTiers?.some((t) => t.value === tier)
  ) {
    fail(`Model "${label}" on ${agent} does not support serviceTier "${tier}".`)
  }
}

export function validateBotLaunch(
  agent: BotAgent,
  launch: BotLaunch,
  ctx: CatalogContext,
  settings: Parameters<typeof explicitStructuredLaunchSeedOptions>[0]
): void {
  if (launch.options && 'model' in launch.options) {
    fail('Launch options cannot contain nested "model"; set model at the top level.')
  }
  if (!BotLaunchSchema.safeParse(launch).success) {
    fail('Invalid launch choice')
  }
  const piRefusal =
    agent === 'pi' && launch.model ? piModelOptionIdRefusal(launch.model) : undefined
  if (piRefusal) {
    fail(piRefusal)
  }
  const parsed =
    launch.model && isAntigravityLeveledModel(agent, launch.model)
      ? parseAntigravityLevelModelId(launch.model)
      : null
  if (parsed && launch.options?.effort !== undefined && launch.options.effort !== parsed.level) {
    fail(
      `Model "${launch.model}" already includes effort "${parsed.level}"; omit --effort or use "${parsed.family}" with --effort ${launch.options.effort}.`
    )
  }
  const def = structuredAgentRuntimeMetadata(agent)?.definition
  for (const key of Object.keys(launch.options ?? {})) {
    if (def && !def.restingOptions.acceptsKey(key)) {
      fail(`Agent "${agent}" does not support option "${key}".`)
    }
  }
  if (ctx.kind === 'live') {
    validateLiveLaunch(agent, launch, ctx, settings)
  } else if (ctx.kind === 'static') {
    const matched =
      launch.model !== undefined
        ? (findCatalogModel(ctx.staticCatalog, launch.model) ??
          fail(unlistedError(agent, launch.model, ctx.staticCatalog.models, false)))
        : (ctx.staticCatalog.models.find((m) => m.isDefault) ?? ctx.staticCatalog.models[0])
    const offered = matched?.options ?? ctx.staticCatalog.unknownModelOptions ?? []
    const label = launch.model ?? matched?.id ?? 'default'
    for (const [key, value] of Object.entries(launch.options ?? {})) {
      const opt =
        offered.find((entry) => entry.id === key) ??
        fail(`Model "${label}" on ${agent} does not support option "${key}".`)
      if (!staticAllows(opt, value) && opt.kind.type === 'select') {
        fail(
          `Model "${label}" on ${agent} does not support ${key} "${value}". Supported values: ${opt.kind.choices.map((c) => c.value).join(', ')}.`
        )
      }
    }
  } else if (ctx.kind === 'uncatalogued') {
    if (launch.model?.toLowerCase() === 'default') {
      fail(
        'Use --model default (or launch: null) to reset to defaults instead of saving literal "default".'
      )
    }
    if (launch.options?.effort?.toLowerCase() === 'default') {
      fail('Use --effort default to clear effort instead of saving literal "default".')
    }
  }
}
