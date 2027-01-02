import type { BotAgent } from '#shared/bot-types'
import { optionsModelOffers, type BotLaunch } from '#shared/bots/chats/bot-launch'
import type { AgentSessionModelOption } from '#shared/agent-session/options/model-catalog/agent-session-model-option'
import { acceptedModelEfforts } from '#shared/agent-session/options/model-catalog/structured-agent-session-discovered-model'
import { confirmsListedEffortAtSend } from '#shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import {
  findCatalogModel,
  getAgentSessionOptionLaunchCatalog
} from '#shared/agent-session/options/agent-session-option-catalog'
import type {
  AgentSessionOptionCatalog,
  CatalogOption
} from '#shared/agent-session/options/catalog-providers/agent-session-option-catalog-types'
import { isAntigravityLeveledModel } from '#shared/agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'
import { CURSOR_CHAT_EFFORT_IDS } from '#shared/agent-session/options/catalog-providers/agent-session-option-catalog-gemini-cursor'
import { explicitStructuredLaunchSeedOptions } from '#shared/native-chat/input/session-options/native-chat-session-option-defaults'
import {
  matchListedModel,
  type ListedModelMatch
} from '../../native-chat/agent-model-catalog/listed-model-match'
import { structuredAgentRuntimeMetadata } from '../../runtime/agent-session/installation/structured-agent-runtime-metadata'
import { InvalidArgumentError } from '../../runtime/rpc/core'

export type CatalogContext =
  | {
      kind: 'live'
      catalogAgent: string
      fastModeSupported: boolean
      verifiedModels: readonly AgentSessionModelOption[]
      fallback?: AgentSessionOptionCatalog
      preservedModel?: string
    }
  | {
      kind: 'static'
      catalogAgent: string
      staticCatalog: AgentSessionOptionCatalog
      preservedModel?: string
    }
  | { kind: 'uncatalogued'; catalogAgent: string }

type LiveCtx = Extract<CatalogContext, { kind: 'live' }>
type StaticCtx = Extract<CatalogContext, { kind: 'static' }>
type LiveTarget = {
  kind: 'live'
  ctx: LiveCtx
  matched: ListedModelMatch | null
  label: string
}
type StaticTarget = { kind: 'static'; offered: readonly CatalogOption[]; label: string }
type OptionTarget = LiveTarget | StaticTarget | { kind: 'uncatalogued' }

function fail(message: string): never {
  throw new InvalidArgumentError(message)
}

const normEffort = (agent: string, value: string) =>
  agent === 'cursor' ? (CURSOR_CHAT_EFFORT_IDS.get(value) ?? value) : value

function unlistedError(
  agent: BotAgent,
  requested: string,
  models: readonly { id: string; label: string }[],
  cmdHint: boolean,
  cliHints: boolean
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
  const more = models.length > sample.length ? ', ...' : ''
  return [
    `Model "${requested}" is not available for ${agent} on this host.`,
    needle === 'default' &&
      (cliHints
        ? 'Use --model default (or launch: null) to reset to defaults.'
        : 'Reset the model setting to default instead of saving "default".'),
    hit && `Did you mean "${hit.id}" (${hit.label})?`,
    sample.length && `Valid model IDs include: ${sample.join(', ')}${more}.`,
    cliHints && cmdHint && `Run \`orca agent models --agent ${agent}\` to list all valid IDs.`
  ]
    .filter(Boolean)
    .join(' ')
}

function listedEffortRefusal(
  agent: BotAgent,
  value: string,
  { ctx, matched, label }: LiveTarget,
  cliHints: boolean
): string | undefined {
  const ca = ctx.catalogAgent
  const row = matched?.row
  if (matched?.impliedEffort && normEffort(ca, value) !== normEffort(ca, matched.impliedEffort)) {
    return cliHints
      ? `Model "${label}" already includes effort "${matched.impliedEffort}"; omit --effort or use "${matched.row.id}" with --effort ${value}.`
      : `Model "${label}" already includes effort "${matched.impliedEffort}"; clear effort or choose "${matched.row.id}" instead.`
  }
  const offered = row ? acceptedModelEfforts(row).map((c) => c.value) : unknownModelEfforts(ca)
  if (
    row?.effortsKnown === false &&
    (confirmsListedEffortAtSend(ca) || ca === 'pi' || !offered.length)
  ) {
    return `Reasoning effort for model "${label}" on ${agent} could not be confirmed by the host catalog.`
  }
  if (!offered.length) {
    return row
      ? `Model "${label}" on ${agent} does not support reasoning effort.`
      : `Cannot verify effort "${value}" for ${agent} without a default model; ${cliHints ? 'pass --model' : 'select a model'} as well.`
  }
  return offered.includes(value) || offered.includes(normEffort(ca, value))
    ? undefined
    : `Model "${label}" on ${agent} does not support effort "${value}". Supported efforts: ${offered.join(', ')}.`
}

function unknownModelEfforts(catalogAgent: string): string[] {
  const effort = getAgentSessionOptionLaunchCatalog(catalogAgent)?.unknownModelOptions?.find(
    (o) => o.id === 'effort'
  )
  return effort?.kind.type === 'select' ? effort.kind.choices.map((c) => c.value) : []
}

function listedOptionRefusal(
  agent: BotAgent,
  key: string,
  value: string,
  { ctx, matched, label }: LiveTarget
): string | undefined {
  const row = matched?.row
  if (
    key === 'fastMode' &&
    value === 'true' &&
    (!ctx.fastModeSupported || (row && row.supportsFastMode !== true))
  ) {
    return `Model "${label}" on ${agent} does not support fastMode.`
  }
  if (
    key === 'serviceTier' &&
    row &&
    value !== 'default' &&
    !row.serviceTiers?.some((t) => t.value === value)
  ) {
    return `Model "${label}" on ${agent} does not support serviceTier "${value}".`
  }
  return undefined
}

function builtInOptionRefusal(
  agent: BotAgent,
  key: string,
  value: string,
  { offered, label }: StaticTarget
): string | undefined {
  // Only a live listing advertises ultracode; Claude ignores it on models without it.
  if (agent === 'claude' && key === 'ultracode' && (value === 'true' || value === 'false')) {
    return undefined
  }
  // Only a live listing names sizes, and a send skips one its model lacks.
  if (key === 'contextWindow') {
    return undefined
  }
  const opt = offered.find((entry) => entry.id === key)
  if (!opt) {
    return `Model "${label}" on ${agent} does not support option "${key}".`
  }
  return opt.kind.type === 'select' &&
    opt.kind.choices.length > 0 &&
    !opt.kind.choices.some((c) => c.value === value)
    ? `Model "${label}" on ${agent} does not support ${key} "${value}". Supported values: ${opt.kind.choices.map((c) => c.value).join(', ')}.`
    : undefined
}

function optionRefusal(
  agent: BotAgent,
  key: string,
  value: string,
  target: OptionTarget,
  cliHints = true
): string | undefined {
  const def = structuredAgentRuntimeMetadata(agent)?.definition
  if (def && !def.restingOptions.acceptsKey(key)) {
    return `Agent "${agent}" does not support option "${key}".`
  }
  if (target.kind === 'live') {
    return key === 'effort'
      ? listedEffortRefusal(agent, value, target, cliHints)
      : listedOptionRefusal(agent, key, value, target)
  }
  if (target.kind === 'static') {
    return builtInOptionRefusal(agent, key, value, target)
  }
  return key === 'effort' && value.toLowerCase() === 'default'
    ? `${cliHints ? 'Use --effort default to clear effort' : 'Clear the effort setting'} instead of saving literal "default".`
    : undefined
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
  if (ctx.kind === 'live') {
    const matched = matchListedModel(ctx.catalogAgent, modelId, ctx.verifiedModels)
    if (!matched) {
      return ctx.fallback ? optionsModelOffers(agent, modelId, carried) : {}
    }
    const target: OptionTarget = { kind: 'live', ctx, matched, label: modelId }
    const isKept = ([k, v]: [string, string]) =>
      !(k === 'effort' && matched.impliedEffort) && !optionRefusal(agent, k, v, target)
    return Object.fromEntries(Object.entries(carried).filter(isKept))
  }
  const source = ctx.kind === 'static' ? optionsModelOffers(agent, modelId, carried) : carried
  return Object.fromEntries(
    Object.entries(source).filter(([k, v]) => !optionRefusal(agent, k, v, { kind: 'uncatalogued' }))
  )
}

/** What the launch's options are checked against; fails on a model this host can't start. */
function launchOptionTarget(
  agent: BotAgent,
  model: string | undefined,
  defaultId: string | undefined,
  ctx: CatalogContext,
  cliHints: boolean
): OptionTarget {
  if (ctx.kind === 'live') {
    return listedModelTarget(agent, model, defaultId, ctx, cliHints)
  }
  if (ctx.kind === 'static') {
    return builtInModelTarget(agent, model, defaultId, ctx, cliHints)
  }
  if (model?.toLowerCase() === 'default') {
    fail(
      cliHints
        ? 'Use --model default (or launch: null) to reset to defaults instead of saving literal "default".'
        : 'Reset the model setting to default instead of saving literal "default".'
    )
  }
  return { kind: 'uncatalogued' }
}

function listedModelTarget(
  agent: BotAgent,
  model: string | undefined,
  defaultId: string | undefined,
  ctx: LiveCtx,
  cliHints: boolean
): OptionTarget {
  const { catalogAgent, verifiedModels } = ctx
  const match = (id: string) => matchListedModel(catalogAgent, id, verifiedModels)
  const defaultRow = verifiedModels.find((m) => m.isDefault)
  if (model === undefined) {
    const matched =
      (defaultId ? match(defaultId) : null) ?? (defaultRow ? { row: defaultRow } : null)
    return { kind: 'live', ctx, matched, label: matched?.row.id ?? 'default' }
  }
  const matched = match(model)
  if (matched || !model) {
    return { kind: 'live', ctx, matched, label: model }
  }
  const builtIn = ctx.fallback ? findCatalogModel(ctx.fallback, model) : null
  if (builtIn) {
    return { kind: 'static', offered: builtIn.options, label: model }
  }
  return isKeptModel(model, ctx)
    ? { kind: 'uncatalogued' }
    : fail(unlistedError(agent, model, verifiedModels, true, cliHints))
}

function builtInModelTarget(
  agent: BotAgent,
  model: string | undefined,
  defaultId: string | undefined,
  ctx: StaticCtx,
  cliHints: boolean
): OptionTarget {
  const { staticCatalog } = ctx
  const matched =
    model !== undefined
      ? findCatalogModel(staticCatalog, model)
      : ((defaultId ? findCatalogModel(staticCatalog, defaultId) : null) ??
        staticCatalog.models.find((m) => m.isDefault) ??
        staticCatalog.models[0])
  if (model !== undefined && !matched && !isKeptModel(model, ctx)) {
    fail(unlistedError(agent, model, staticCatalog.models, false, cliHints))
  }
  return {
    kind: 'static',
    offered: matched?.options ?? staticCatalog.unknownModelOptions ?? [],
    label: model ?? matched?.id ?? 'default'
  }
}

/** The model saved before this change stays allowed, though no catalog lists it. */
const isKeptModel = (model: string, ctx: LiveCtx | StaticCtx): boolean =>
  model === ctx.preservedModel && model.toLowerCase() !== 'default'

export function validateBotLaunch(
  agent: BotAgent,
  launch: BotLaunch,
  ctx: CatalogContext,
  settings: Parameters<typeof explicitStructuredLaunchSeedOptions>[0],
  cliHints = true
): void {
  const defaultId = explicitStructuredLaunchSeedOptions(settings, agent)?.model
  const target = launchOptionTarget(agent, launch.model, defaultId, ctx, cliHints)
  const opts = launch.options ?? {}
  const m = target.kind === 'live' ? target.matched : null
  const checks: [string, string][] = Object.entries(opts)
  if (m?.impliedEffort && opts.effort === undefined) {
    checks.push(['effort', m.impliedEffort])
  }
  if (m?.impliedFastMode && opts.fastMode === undefined) {
    checks.push(['fastMode', 'true'])
  }
  for (const [k, v] of checks) {
    const refusal = optionRefusal(agent, k, v, target, cliHints)
    if (refusal) {
      fail(refusal)
    }
  }
}
