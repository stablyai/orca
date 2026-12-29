import {
  agentPickerDraft,
  agentPickerEffectiveChoices,
  type AgentPickerDraft,
  type AgentPickerDraftOwner,
  type AgentPickerEntry,
  type AgentPickerSurface
} from '#shared/agent-launch/picker/agent-launch-picker'
import { agentPickerPanelArguments } from '#shared/agent-launch/picker/agent-launch-picker-arguments'
import { launchAgentPickerDraft } from '#shared/agent-launch/picker/agent-launch-picker-authority'
import { applyAgentPickerEdit } from '#shared/agent-launch/picker/agent-launch-picker-edits'
import { parseStructuredLaunchSeedOptions } from '#shared/native-chat/input/session-options/structured-launch-seed-options'
import type { AgentDedicatedChoices } from '#shared/agent-launch/choices/agent-launch-choices'
import {
  joinEffort,
  splitEffort,
  ULTRACODE_DEFAULT_EFFORT
} from '#shared/native-chat/input/session-options/native-chat-effort-levels'
import { offeredSurface } from './AgentLaunchOpenIn'
import { agentLaunchSetupState } from './agent-launch-setup-state'

type Agent = AgentPickerEntry['agent']
type AgentSetups = { last: AgentPickerDraft; byModel: Map<string, AgentPickerDraft> }

// The form holds one agent's setup, so where each of the others last opened is kept here.
const openedIn = new WeakMap<AgentPickerDraftOwner, Map<Agent, AgentPickerSurface>>()
// Another computer lists other models, so setups are kept for each one.
const setupsOf = new WeakMap<AgentPickerDraftOwner, Map<string, AgentSetups>>()

const setupsKey = (entry: AgentPickerEntry): string =>
  JSON.stringify([entry.agent, entry.draftTarget?.executionHostId])

const shownModel = (entry: AgentPickerEntry, draft: AgentPickerDraft): string | undefined =>
  agentLaunchSetupState(entry, draft, undefined, false).currentModel

export function keepOpenedSurface(
  scope: AgentPickerDraftOwner,
  agent: Agent,
  surface: AgentPickerSurface
): void {
  openedIn.set(scope, (openedIn.get(scope) ?? new Map()).set(agent, surface))
}

/** Keeps a setup for when its agent or model is picked again. Call it on each pick or edit: for the setup being left, then for the new one. */
export function rememberDraft(
  scope: AgentPickerDraftOwner,
  entry: AgentPickerEntry,
  draft: AgentPickerDraft
): void {
  keepOpenedSurface(scope, entry.agent, draft.surface)
  const setups = setupsOf.get(scope) ?? new Map<string, AgentSetups>()
  setupsOf.set(scope, setups)
  const byModel = setups.get(setupsKey(entry))?.byModel ?? new Map<string, AgentPickerDraft>()
  const model = shownModel(entry, draft)
  if (model !== undefined) {
    byModel.set(model, draft)
  }
  setups.set(setupsKey(entry), { last: draft, byModel })
}

/** Moves a setup between chat and terminal with the model and options it shows; each has its own saved ones. */
export function switchSurface(
  entry: AgentPickerEntry,
  draft: AgentPickerDraft,
  surface: AgentPickerSurface
): AgentPickerDraft {
  if (surface === draft.surface) {
    return draft
  }
  const shown = agentPickerPanelArguments(entry, draft).choices
  // The draft's own values win: a terminal shows a chat-only level as the plain one it runs.
  const { model, ...options } =
    parseStructuredLaunchSeedOptions({
      ...shown.options,
      model: draft.choices.model ?? shown.model
    }) ?? {}
  return {
    ...draft,
    surface,
    choices: {
      ...draft.choices,
      ...(model ? { model } : {}),
      options: { ...options, ...draft.choices.options }
    }
  }
}

/** The agent's setup, or the one a row with `patch` would start, on `surface` when the row needs one. `value` is what the form holds. */
export function ownDraft(
  entry: AgentPickerEntry,
  value: AgentPickerDraft | undefined,
  scope: AgentPickerDraftOwner,
  patch?: AgentDedicatedChoices,
  surface?: AgentPickerSurface
): AgentPickerDraft {
  // A form that holds nothing shows its defaults, so no kept setup may stand in for them.
  const kept = value && setupsOf.get(scope)?.get(setupsKey(entry))
  const own = value?.agent === entry.agent ? value : kept?.last
  const held = own
    ? { ...launchAgentPickerDraft(entry, own), surface: offeredSurface(entry, own.surface) }
    : agentPickerDraft(entry, offeredSurface(entry, openedIn.get(scope)?.get(entry.agent)))
  const draft = surface ? switchSurface(entry, held, surface) : held
  if (!patch) {
    return draft
  }
  if (patch.options?.effort === ULTRACODE_DEFAULT_EFFORT) {
    // A row naming only Ultracode turns it on at the level its model has, as the card's switch does.
    const { effort: _ultracode, ...options } = patch.options
    const picked = ownDraft(entry, value, scope, { ...patch, options }, surface)
    const { level } = splitEffort(agentPickerEffectiveChoices(entry, picked).options?.effort)
    return applyAgentPickerEdit(entry, picked, {
      kind: 'choice',
      patch: { options: { effort: joinEffort(level, true) ?? ULTRACODE_DEFAULT_EFFORT } }
    })
  }
  const { model, ...rest } = patch
  const shown = model === undefined ? undefined : shownModel(entry, draft)
  const before = model === undefined ? undefined : kept?.byModel.get(model)
  const setSoFar = Object.keys(draft.choices.options ?? {}).length > 0
  // With no other model shown, what was set so far is for this one.
  if (model === undefined || shown === model || (shown === undefined && (setSoFar || !before))) {
    return applyAgentPickerEdit(entry, draft, { kind: 'choice', patch })
  }
  const start = before
    ? switchSurface(entry, launchAgentPickerDraft(entry, before), draft.surface)
    : agentPickerDraft(entry, draft.surface)
  const { permissionMode } = draft.choices
  const picked = {
    ...start,
    // Arguments saved since may name another model, which must not replace this pick.
    ...(start.literalKeys
      ? { literalKeys: start.literalKeys.filter((key) => key !== 'model') }
      : {}),
    choices: { ...start.choices, ...(permissionMode ? { permissionMode } : {}), model }
  }
  return Object.keys(rest).length
    ? applyAgentPickerEdit(entry, picked, { kind: 'choice', patch: rest })
    : picked
}
