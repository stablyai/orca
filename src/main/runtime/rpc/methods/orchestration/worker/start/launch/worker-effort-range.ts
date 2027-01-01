// Keeps a worker a bot starts inside that bot's effort range; a start by anyone else is untouched.
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import {
  findCatalogModel,
  findCatalogOption,
  getAgentSessionOptionLaunchCatalog
} from '#shared/agent-session/options/agent-session-option-catalog'
import { isAntigravityLeveledModel } from '#shared/agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'
import { resolveAgentSessionOptionLaunch } from '#shared/agent-session/options/launch/agent-session-option-launch'
import {
  confirmsListedEffortAtSend,
  usesModelSpecificAcpEfforts
} from '#shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { acceptedModelEfforts } from '#shared/agent-session/options/model-catalog/structured-agent-session-discovered-model'
import {
  describeEffortRange,
  effortIsInRange,
  effortIsRanked,
  effortWithinRange,
  type BotAgentEffortRange
} from '#shared/bots/settings/bot-agent-effort-range'
import {
  explicitStructuredLaunchSeedOptions,
  structuredLaunchModelSeedOptions
} from '#shared/native-chat/input/session-options/native-chat-session-option-defaults'
import { botOfHome } from '../../../../../../../bots/workspaces/bot-home-membership'
import {
  sessionCallerOf,
  type OrchestrationEntryCaller
} from '../../../../../../orchestration/addressing/orchestration-caller-identity'
import type { RuntimeBotsPart } from '../../../../../../agent-session/runtime-bots-part'
import type { RuntimeHostPart } from '../../../../../../construction/runtime-host-part'
import type { StructuredChatHostPart } from '../../../../../../session-tabs/chat/structured-chat-host-part'
import { supportedStructuredSeedOptions } from '../../../../../../agent-session/installation/structured-agent-runtime-metadata'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import {
  agentCommandOverrideRefusal,
  formatDroppedInheritedLaunchWarning,
  joinWorkerStartWarnings,
  withOwnerEffort
} from './worker-launch-preferences'
import type { WorkerFollowUp } from '../../follow-up/worker-follow-up-placement'
import type { WorkerStartInput } from '../worker-start-input'
import type { preflightWorkerLaunchMode } from './worker-agent-host-preflight'

type BotsRuntime = { parts: { bots: Pick<RuntimeBotsPart, 'records'> } }
type CatalogRuntime = {
  parts: { chatHost: Pick<StructuredChatHostPart, 'structuredAgentModelCatalog'> }
}
type Surface = 'structured' | 'terminal'
type WorkerLaunch = Awaited<ReturnType<typeof preflightWorkerLaunchMode>>['launch']
type FittedLaunch = { launch: WorkerLaunch; warning?: string }
export type RangedWorkerLaunch = WorkerLaunch & {
  /** For a chat that falls back to a terminal, which can take less: the launch before the range moved it, and the range. */
  unranged?: { launch: WorkerLaunch; fit: (launch: WorkerLaunch) => Promise<WorkerLaunch> }
}
type RangedStart = {
  runtime: CatalogRuntime & { parts: { host: Pick<RuntimeHostPart, 'requireStore'> } }
  agent: TuiAgent
  surface: Surface
  range: BotAgentEffortRange
  /** Reopens a terminal, whatever `surface` says. */
  reopens?: boolean
  launch: WorkerLaunch
  held?: WorkerStartInput['heldEffort']
  /** `held` is the owner's: started as named, or refused before anything is created. */
  ownerEffort?: true
  /** The launch's effort came from the bot's chat, so nobody asked for it. */
  effortFromBotChat?: true
}
type OfferedEfforts = { levels: readonly string[]; standard?: string }

/** The range this start is under: its own bot's, or the one a paired Orca sent for its bot. An effort
 *  the owner named is under none. */
export function workerStartEffortRange(
  runtime: BotsRuntime,
  params: Pick<WorkerStartInput, 'agentEffortRange' | 'effort' | 'ownerEffort'>,
  caller: OrchestrationEntryCaller | undefined
): BotAgentEffortRange | undefined {
  if (params.ownerEffort && params.effort) {
    return undefined
  }
  return caller?.kind === 'peer'
    ? params.agentEffortRange
    : botOfHome(runtime.parts.bots.records, sessionCallerOf(caller))?.agentEffortRange
}

/** Under a range, an effort named without a model waits for the range, so the start is otherwise the
 *  one without it and nothing refuses it first. */
export function holdEffortForRange(
  runtime: BotsRuntime,
  params: WorkerStartInput,
  followUp: WorkerFollowUp | undefined,
  caller: OrchestrationEntryCaller | undefined
): WorkerStartInput {
  const { agentEffortRange, model, effort, inheritedLaunchPreferences: inherited } = params
  if (!effort || model || params.on || !startsWorkerProcess(params, followUp)) {
    return params
  }
  const range = workerStartEffortRange(runtime, { agentEffortRange }, caller)
  return range ? { ...params, effort: undefined, heldEffort: { effort, inherited, range } } : params
}

/** A custom ACP agent takes no effort, so the start's own check refuses or drops the held one. */
export function withoutHoldForCustomAgent(params: WorkerStartInput): WorkerStartInput {
  const { agent, heldEffort } = params
  return heldEffort && agent && !isTuiAgent(agent)
    ? { ...params, effort: heldEffort.effort, heldEffort: undefined }
    : params
}

/** A reused terminal or reopened chat keeps the effort it runs; only a new agent process takes one. */
export function startsWorkerProcess(
  params: Pick<WorkerStartInput, 'terminal'>,
  followUp: WorkerFollowUp | undefined
): boolean {
  const reopensChat = Boolean(followUp?.reopen) && !followUp?.reopensTerminal
  return !params.terminal && !followUp?.retainedChat && !reopensChat
}

/** A start's launch, kept in the range the start is under, if any. `warning` is the last fit's, so read
 *  it once the worker is placed. */
export async function workerLaunchInRange({
  runtime,
  params,
  startsProcess,
  caller,
  launch,
  agent,
  surface,
  reopens
}: Pick<RangedStart, 'launch' | 'surface' | 'reopens'> & {
  runtime: BotsRuntime & RangedStart['runtime']
  agent: TuiAgent | undefined
  params: WorkerStartInput
  startsProcess: boolean
  caller: OrchestrationEntryCaller | undefined
}): Promise<{ launch: RangedWorkerLaunch; warning?: string }> {
  const { heldEffort: held, ownerEffort, effortFromBotChat } = params
  // An inherited effort dropped by now is no longer the owner's to keep outside the range.
  const kept = launch.receipt.requested.effort ?? undefined
  // The owner can clear the range while the start is checked, which would lose the held effort.
  const range = held?.range ?? workerStartEffortRange(runtime, { ...params, effort: kept }, caller)
  if (!startsProcess || !range) {
    return { launch }
  }
  if (launch.customAcpAgent) {
    const why = 'custom ACP agents use their configured chat settings'
    return { launch, warning: rangeNotAppliedWarning(range, why) }
  }
  if (!agent) {
    return { launch }
  }
  const start = { runtime, agent, range, reopens, held, ownerEffort, effortFromBotChat }
  const fitted = await withWorkerEffortInRange({ ...start, surface, launch })
  if (surface !== 'structured') {
    return fitted
  }
  const fit = async (unranged: WorkerLaunch): Promise<WorkerLaunch> => {
    ranged.warning = undefined
    const again = await withWorkerEffortInRange({ ...start, surface: 'terminal', launch: unranged })
    ranged.warning = again.warning
    return { ...again.launch, receipt: withOwnerEffort(again.launch.receipt, ownerEffort) }
  }
  const ranged = { ...fitted, launch: { ...fitted.launch, unranged: { launch, fit } } }
  return ranged
}

/** `launch` at an effort in `range`. A model that offers none launches as it would without a range. */
async function withWorkerEffortInRange(args: RangedStart): Promise<FittedLaunch> {
  const { agent, range, held } = args
  const alone = held?.effort
  const surface = args.reopens ? 'terminal' : args.surface
  const launch = alone ? withRequestedEffort(args.launch, alone) : args.launch
  const { listedEfforts: admitted, ...named } = launch.preferences ?? {}
  const asked = alone ? { ...named, effort: alone } : named
  const settings = args.runtime.parts.host.requireStore().getSettings()
  // What this worker would run without a range: the start's own choice over Settings > Agents.
  const seed = asked.model
    ? structuredLaunchModelSeedOptions(settings, agent, { ...asked, model: asked.model })
    : { ...explicitStructuredLaunchSeedOptions(settings, agent), ...asked }
  const offered = await offeredEfforts(args.runtime, agent, surface, seed.model, admitted, alone)
  const owners = args.ownerEffort && alone
  const effort =
    offered &&
    (owners
      ? offered.levels.find((level) => level === owners)
      : effortWithinRange(offered.levels, startingEffort(seed.effort, offered), range))
  const model = seed.model ?? `${agent}'s default model`
  // Startup refuses an effort next to such a command, and a range must never fail a start.
  const commandConflicts = (preferences: { model?: string; effort?: string } = {}) =>
    surface === 'terminal' &&
    agentCommandOverrideRefusal(args.runtime.parts.host, agent, preferences) !== undefined
  const commandRefuses =
    effort &&
    commandConflicts({ model: asked.model, effort }) &&
    `the command for ${agent} in Settings already sets a model or effort, or can't be read`
  if (
    owners &&
    (!effort ||
      commandRefuses ||
      !launchTakesEffort(agent, surface, asked.model, effort, offered.levels))
  ) {
    const refusal =
      offered && !effort
        ? `Without --model this worker runs ${model}, which has no effort ${owners}.`
        : commandRefuses
          ? `Orca can't set effort ${owners}: ${commandRefuses}.`
          : `Orca can't set effort ${owners} for this ${agent} ${surface === 'structured' ? 'chat' : 'terminal'} without --model.`
    if (!held?.inherited) {
      throw ownerEffortRefused(refusal)
    }
    const ranged = await withWorkerEffortInRange({ ...args, held: undefined })
    const dropped = formatDroppedInheritedLaunchWarning({ effort: owners }, refusal)
    return { ...ranged, warning: joinWorkerStartWarnings(dropped, ranged.warning) }
  }
  const notApplied = (why: string) => ({ launch, warning: rangeNotAppliedWarning(range, why) })
  if (!effort) {
    return notApplied(`Orca knows no effort in it for ${model}`)
  }
  if (commandRefuses) {
    // The start's own model or effort is refused at startup, as it is without a range.
    return commandConflicts(launch.preferences) ? { launch } : notApplied(commandRefuses)
  }
  const takesEffort = (named: string | undefined) =>
    launchTakesEffort(agent, surface, named, effort, offered.levels)
  if (!takesEffort(asked.model)) {
    return notApplied(
      // A follow-up that reopens a terminal has no --model to name.
      !args.reopens && takesEffort(seed.model)
        ? `${agent} in a terminal takes an effort only when the start names --model`
        : `Orca can't set effort ${effort} for ${model} when it ${args.reopens ? 'reopens' : 'starts'} ${agent} in a ${surface === 'structured' ? 'chat' : 'terminal'}`
    )
  }
  const { receipt } = launch
  return {
    launch: {
      preferences: {
        ...asked,
        effort,
        ...(agent === 'antigravity' ? { listedEfforts: admitted ?? offered.levels } : {})
      },
      receipt: { ...receipt, effective: { ...(receipt.effective ?? receipt.requested), effort } }
    },
    ...(asked.effort && asked.effort !== effort && !(args.effortFromBotChat && !alone)
      ? { warning: movedEffortWarning(asked.effort, effort, range) }
      : {})
  }
}

/** A server too old to take the range: an effort named here moves here, and one left out can't be set. */
export function withEffortForOlderServer<
  T extends Pick<
    WorkerStartInput,
    | 'agent'
    | 'model'
    | 'effort'
    | 'ownerEffort'
    | 'terminal'
    | 'agentEffortRange'
    | 'inheritedLaunchPreferences'
  >
>(
  runtime: BotsRuntime,
  params: T,
  caller: OrchestrationEntryCaller | undefined,
  serverName: string,
  runsItsOwnStart = false
): { params: T; warning?: string } {
  const { agentEffortRange, ownerEffort, model, effort: asked } = params
  if (
    ownerEffort &&
    asked &&
    !model &&
    !params.inheritedLaunchPreferences &&
    workerStartEffortRange(runtime, { agentEffortRange }, caller)
  ) {
    throw ownerEffortRefused(
      `${serverName} runs an older Orca that takes effort ${asked} only with --model.`
    )
  }
  const range = workerStartEffortRange(runtime, params, caller)
  if (!range || params.terminal) {
    return { params }
  }
  const { agent } = params
  if (asked && !model) {
    return {
      params: { ...params, effort: undefined },
      warning: `Effort ${asked} was left out and this bot's effort range (${describeEffortRange(range)}) was not applied: ${serverName} runs an older Orca that can't take one. Update Orca there; until then it takes an effort only with --model.`
    }
  }
  // Such a server checks an Antigravity level against its own listing; the built-in one is shorter.
  if (runsItsOwnStart && agent === 'antigravity' && asked && effortIsInRange(asked, range)) {
    return { params }
  }
  const offered = agent && model && asked ? builtInEfforts(agent, model) : undefined
  const effort =
    offered && asked
      ? effortWithinRange(offered.levels, startingEffort(asked, offered), range)
      : undefined
  if (!effort) {
    return {
      params,
      warning: `This bot's effort range (${describeEffortRange(range)}) was not applied: ${serverName} runs an older Orca that can't take one. Update Orca there; until then it takes an effort only with --model.`
    }
  }
  return effort === asked
    ? { params }
    : { params: { ...params, effort }, warning: movedEffortWarning(asked!, effort, range) }
}

const ownerEffortRefused = (why: string): OrchestrationError =>
  new OrchestrationError('capability_unsupported', why, { effectsApplied: false })

const withRequestedEffort = (launch: WorkerLaunch, effort: string): WorkerLaunch => ({
  ...launch,
  receipt: { ...launch.receipt, requested: { ...launch.receipt.requested, effort } }
})

/** Instead of the warning above, for a start there that dropped its model and effort. */
export const droppedEffortRangeWarning = (
  range: BotAgentEffortRange | undefined,
  serverName: string
): string | undefined =>
  range &&
  `This bot's effort range (${describeEffortRange(range)}) was not applied: ${serverName} runs an older Orca that can't take one, so the worker started as it would without a range. Update Orca there.`

/** A name that is no strength can't be placed in a range, so it counts as leaving the effort to the model. */
const startingEffort = (named: string | undefined, offered: OfferedEfforts): string =>
  [named, offered.standard].find((level) => level !== undefined && effortIsRanked(level)) ??
  'medium'

const rangeNotAppliedWarning = (range: BotAgentEffortRange, why: string): string =>
  `This bot's effort range (${describeEffortRange(range)}) was not applied: ${why}, so the worker started as it would without a range.`

const movedEffortWarning = (asked: string, effort: string, range: BotAgentEffortRange): string =>
  effortIsInRange(asked, range)
    ? `The chosen model has no effort ${asked}, so the worker started at ${effort}, inside this bot's effort range (${describeEffortRange(range)}).`
    : `Effort ${asked} is not in this bot's effort range (${describeEffortRange(range)}), so the worker started at ${effort}.`

async function offeredEfforts(
  runtime: CatalogRuntime,
  agent: TuiAgent,
  surface: Surface,
  model: string | undefined,
  admitted?: readonly string[],
  effortWithoutModel?: string
): Promise<OfferedEfforts | undefined> {
  // These can refuse a level their model turns out to lack, and a range must never fail a start.
  if (
    confirmsListedEffortAtSend(agent) ||
    (usesModelSpecificAcpEfforts(agent) && !model) ||
    (model && isAntigravityLeveledModel(agent, model))
  ) {
    return undefined
  }
  const row = await savedModelRow(runtime, agent, model)
  if (row && row.effortsKnown !== false) {
    const choices = surface === 'structured' ? acceptedModelEfforts(row) : row.efforts
    const levels = choices.map(({ value }) => value)
    return {
      // The saved listing can change after the one that admitted this start (Antigravity only).
      levels: admitted ? levels.filter((level) => admitted.includes(level)) : levels,
      standard: row.defaultEffort
    }
  }
  if (admitted) {
    return { levels: admitted }
  }
  // agy starts another model for a pair it lacks, so an effort for the Settings model needs its listing.
  const needsListing = agent === 'antigravity' && effortWithoutModel !== undefined
  return needsListing || usesModelSpecificAcpEfforts(agent)
    ? undefined
    : builtInEfforts(agent, model)
}

/** Only a listing already on disk: a start never waits for one. */
async function savedModelRow(runtime: CatalogRuntime, agent: TuiAgent, model: string | undefined) {
  try {
    const catalog = await runtime.parts.chatHost.structuredAgentModelCatalog()
    const listing = await catalog?.read({ agent, progress: false, savedOnly: true })
    return listing && listing.origin !== 'unknown'
      ? listing.models.find((row) => (model ? row.id === model : row.isDefault))
      : undefined
  } catch {
    return undefined
  }
}

function builtInEfforts(agent: string, model: string | undefined): OfferedEfforts | undefined {
  const catalog = getAgentSessionOptionLaunchCatalog(agent)
  const row =
    catalog &&
    (model ? findCatalogModel(catalog, model) : catalog.models.find(({ isDefault }) => isDefault))
  const option = row
    ? findCatalogOption(row, 'effort')
    : catalog?.unknownModelOptions?.find(({ id }) => id === 'effort')
  return option?.kind.type === 'select'
    ? { levels: option.kind.choices.map(({ value }) => value), standard: option.kind.defaultValue }
    : undefined
}

function launchTakesEffort(
  agent: TuiAgent,
  surface: Surface,
  model: string | undefined,
  effort: string,
  listed: readonly string[]
): boolean {
  if (surface === 'structured') {
    return supportedStructuredSeedOptions(agent, { effort }).effort === effort
  }
  // OpenCode applies a terminal's effort from its config overlay, which needs the model.
  return agent === 'opencode'
    ? model !== undefined
    : resolveAgentSessionOptionLaunch(
        agent,
        { ...(model ? { model } : {}), effort },
        [],
        false,
        [],
        undefined,
        undefined,
        agent === 'antigravity' ? listed : undefined
      ).appliedValues.effort === effort
}
