import type {
  AgentSessionAcceptedInputSources,
  AgentSessionOptionsResult
} from '#shared/agent-session/options/protocol/agent-session-options-result'
import { listedModelDescribing } from '#shared/agent-session/options/model-catalog/structured-agent-session-listed-model'
import { savedEffectiveEffort } from '#shared/agent-session/options/reconciliation/structured-agent-session-effective-effort'
import { ULTRACODE_EFFORT } from '#shared/native-chat/input/session-options/native-chat-effort-levels'
import type { StructuredAgentDefinition } from '../providers/structured-agent-definition'
import {
  confirmedCurrentOptions,
  type StructuredAgentSessionLiveOptions,
  type StructuredAgentSessionRestingOptions
} from './structured-agent-session-option-models'

/** The next turn's options from the saved choices and what the agent reports, with where each came from. */
export function structuredAgentSessionCurrentOptions({
  agent,
  restingRules,
  stored,
  reported,
  selected,
  restingOptions,
  displayDefault,
  projectCurrent
}: {
  agent: string
  restingRules: StructuredAgentDefinition['restingOptions'] | undefined
  /** The chat's saved options. */
  stored: Readonly<Record<string, string>>
  /** The running child's answer, or the answer at rest. */
  reported: Pick<AgentSessionOptionsResult, 'models' | 'current'>
  /** The answer at rest where a child runs, else `reported`. */
  selected: Pick<AgentSessionOptionsResult, 'current'>
  restingOptions: StructuredAgentSessionRestingOptions
  displayDefault: string | undefined
  projectCurrent: StructuredAgentSessionLiveOptions['projectCurrent']
}) {
  const listed = restingRules?.listedSelection?.(stored, reported.models)
  const { effort: storedEffort, contextWindow: storedContextWindow, ...choices } = listed ?? stored
  const model =
    choices.model ?? (reported.current.model || selected.current.model || displayDefault)
  const { saved: savedContextWindow, current: contextWindow } = resolveContextWindow(
    model,
    storedContextWindow,
    reported,
    selected,
    restingOptions
  )
  const split = restingRules?.chatModelSplitsVariant && listed
  const override = model === reported.current.model ? undefined : stored.effort
  const { effort, standIn: level } = currentEffort(
    agent,
    model,
    storedEffort,
    restingOptions,
    split || agent === 'antigravity'
      ? { models: reported.models, override: split ? override : undefined }
      : undefined
  )
  // Shown and sent, never saved; the answer at rest withholds it under launch arguments.
  const standIn = level === restingOptions.current.effort ? level : undefined
  const saved: Readonly<Record<string, string>> = {
    ...choices,
    ...(effort ? { effort } : {}),
    ...(savedContextWindow ? { contextWindow: savedContextWindow } : {})
  }
  const projected = projectCurrent?.({ ...saved, ...(model ? { model } : {}) })
  const current = {
    ...selected.current,
    ...reported.current,
    // Only the catalog can distinguish a split selector from a literal model ID containing '#'.
    ...(split && listed.model && effort && stored.model?.startsWith(`${listed.model}#`)
      ? { savedModelSelector: stored.model }
      : {}),
    ...(model !== undefined ? { model } : {}),
    // Another running model's reported effort counts only if the selected model's listing offers it.
    effort:
      effort ??
      standIn ??
      (model === reported.current.model
        ? reported.current.effort
        : savedEffectiveEffort({ model, effort: reported.current.effort }, agent, restingOptions)
            .effort),
    // Unsaved, what the agent runs wins over the answer at rest, which can only say off.
    ultracode:
      saved.ultracode === undefined && saved.effort !== ULTRACODE_EFFORT
        ? (reported.current.ultracode ?? selected.current.ultracode)
        : selected.current.ultracode,
    // A running model's Fast says nothing about another selected model, which keeps its own default.
    fastMode:
      selected.current.fastMode ??
      (model === reported.current.model ? reported.current.fastMode : undefined),
    // The saved tier as the shared speed rule runs it under the saved model.
    ...(restingRules?.acceptsKey('interactionMode')
      ? {
          interactionMode:
            saved.interactionMode === 'plan' ? ('plan' as const) : ('default' as const)
        }
      : {}),
    serviceTier:
      saved.serviceTier !== undefined
        ? selected.current.serviceTier
        : (reported.current.serviceTier ?? selected.current.serviceTier),
    contextWindow
  }
  // Unsaved defaults are shown, never sent: the agent's own config decides what an unpicked chat runs.
  const defaultedBy = (key: 'model' | 'effort') =>
    key === 'model' && !reported.current.model
      ? displayDefault !== undefined || selected.current.defaulted?.includes(key) === true
      : reported.current.defaulted?.includes(key) === true
  const acceptedInputSources: AgentSessionAcceptedInputSources = {}
  for (const key of [
    'model',
    'effort',
    'ultracode',
    'fastMode',
    'serviceTier',
    'interactionMode',
    'contextWindow'
  ] as const) {
    if (current[key] !== undefined && saved[key] !== undefined) {
      acceptedInputSources[key] = 'saved'
    }
  }
  if (standIn) {
    acceptedInputSources.effort = 'seeded'
  }
  if (saved.fastMode === undefined && selected.current.fastMode === false) {
    acceptedInputSources.fastMode = 'policy'
  }
  return {
    model,
    saved,
    current,
    acceptedInputSources,
    defaulted: (['model', 'effort'] as const).filter(
      (key) => saved[key] === undefined && defaultedBy(key)
    ),
    confirmed: confirmedCurrentOptions(current, projected ?? reported.current),
    reportedEffort: projected?.confirmed?.includes('effort') ? projected.effort : undefined
  }
}

function resolveContextWindow(
  model: string | undefined,
  stored: string | undefined,
  reported: Pick<AgentSessionOptionsResult, 'models' | 'current'>,
  selected: Pick<AgentSessionOptionsResult, 'current'>,
  restingOptions: StructuredAgentSessionRestingOptions
): { saved: string | undefined; current: string | undefined } {
  const modelRows = reported.models.length > 0 ? reported.models : restingOptions.models
  const choices = model ? modelRows.find((row) => row.id === model)?.contextWindows : undefined
  const valid = (value: string | undefined): string | undefined =>
    value && choices?.some((choice) => choice.value === value) ? value : undefined
  const saved = valid(stored)
  return {
    saved,
    current: saved ?? valid(reported.current.contextWindow) ?? valid(selected.current.contextWindow)
  }
}

// A live menu and the saved catalog can disagree while a model is changing.
function currentEffort(
  agent: string,
  model: string | undefined,
  effort: string | undefined,
  resting: StructuredAgentSessionRestingOptions,
  menu: { models: AgentSessionOptionsResult['models']; override: string | undefined } | undefined
): ReturnType<typeof savedEffectiveEffort> {
  const override = menu?.override
  if (
    override &&
    override !== effort &&
    model &&
    resting.listedModelIds &&
    resting.inventory.origin !== 'unknown'
  ) {
    const row = listedModelDescribing(resting.inventory.models, resting.listedModelIds, model)
    if (row?.efforts.some((level) => level.value === override)) {
      return { effort: override }
    }
  }
  const saved = savedEffectiveEffort({ model, effort }, agent, resting)
  if (saved.effort || !menu || !effort) {
    return saved
  }
  const live = menu.models.find((row) => row.id === model)
  return live?.efforts.some((level) => level.value === effort) ? { effort } : {}
}
