import { defaultFilter } from 'cmdk'
import { modelPickerSections } from '../../../../shared/agent-session/options/model-catalog/legacy-agent-models'
import { savedModelLabel } from '../../../../shared/agent-session/options/model-catalog/model-id-label'
import { nativeChatModelDuplicateNameDetails } from '../../../../shared/native-chat/input/session-options/native-chat-model-duplicate-names'
import {
  agentPickerModelMenu,
  agentPickerUsesComposerModelMenu
} from '../../../../shared/agent-launch/picker/agent-launch-picker-catalog'
import {
  TEXT_ACTION_DEFAULT_MODEL,
  textActionArgumentsOwnEffort
} from '../../../../shared/agent-launch/picker/agent-launch-picker-text-action'
import { ULTRACODE_EFFORT } from '#shared/native-chat/input/session-options/native-chat-effort-levels'
import { withLaunchEffortDefault } from './agent-launch-setup-default-effort'
import { terminalIgnoresEffort } from './agent-model-start-detail'
import { agentPickerModelIsFlagOnly } from './agent-launch-picker-cli-model-catalog'
import { translate } from '@/i18n/i18n'
import { sayAgentSessionFailureTranslated } from '@/lib/agent-session/failure-text/agent-session-failure-words-text'
import type { Translate } from '@/i18n/use-translate'
import type {
  SessionOptionDescriptor,
  SessionOptionSelectChoice
} from '../../../../shared/native-chat/input/native-chat-session-options'
import type {
  agentPickerEntryOptions,
  agentPickerModels
} from '../../../../shared/agent-launch/picker/agent-launch-picker-catalog'
import type {
  AgentPickerEntry,
  AgentPickerDraft,
  AgentPickerModel,
  AgentPickerSurface
} from '../../../../shared/agent-launch/picker/agent-launch-picker'
import type { agentPickerPanelArguments } from '../../../../shared/agent-launch/picker/agent-launch-picker-arguments'

type AgentLaunchSetupOptionRowsInput = {
  options: ReturnType<typeof agentPickerEntryOptions>
  models: ReturnType<typeof agentPickerModels>
  entry: AgentPickerEntry
  draft: AgentPickerDraft
  currentModel: string | undefined
  argumentsView: ReturnType<typeof agentPickerPanelArguments>
  defaultsPending: boolean | undefined
  disabled: boolean | undefined
  argumentsKnown: boolean
  effortDefault?: EffortDefaultStop
}

/** Whether the levels lead with Default: always, never, or only where the model's own level is not known. */
export type EffortDefaultStop = boolean | 'unless-known'

function argumentsOwnedRow(
  id: string,
  label: string,
  category: SessionOptionDescriptor['category'],
  t: Translate = translate
): SessionOptionDescriptor {
  return {
    id,
    label,
    category,
    kind: {
      type: 'select',
      choices: [
        {
          value: 'arguments',
          label: t('agentPicker.setByArguments', 'Set by your Arguments')
        }
      ],
      currentValue: 'arguments'
    },
    valueSource: 'default',
    transport: 'agent-session',
    settable: false
  }
}

/** Clearing Effort keeps the selected model, so its default is that model's inherited effort.
 *  Why short: it sits in the effort row beside every level; its name still says what it inherits. */
function textEffortDefaultChoice(
  kind: {
    choices: readonly { value: string; label: string }[]
    defaultValue: string
  },
  t: Translate = translate
): SessionOptionSelectChoice {
  const effort = kind.choices.find((choice) => choice.value === kind.defaultValue)?.label
  const short = t('settings.sourceControl.actionModel.effortDefault', 'Default')
  return {
    value: TEXT_ACTION_DEFAULT_MODEL,
    label: effort
      ? t('agentPicker.sameAsTextDefault', 'Same as default · {{value0}}', { value0: effort })
      : short,
    shortLabel: short
  }
}

export function agentLaunchSetupOptionRows(
  {
    options,
    models,
    entry,
    draft,
    currentModel,
    argumentsView,
    defaultsPending,
    disabled,
    argumentsKnown,
    effortDefault
  }: AgentLaunchSetupOptionRowsInput,
  t: Translate = translate
): SessionOptionDescriptor[] {
  // Shown even when the menu's model has no levels, so Effort explains where it is set.
  if (textActionArgumentsOwnEffort(entry, draft)) {
    return [
      argumentsOwnedRow('effort', options[0]?.label ?? 'Reasoning effort', 'thought_level', t)
    ]
  }
  const effort = agentPickerModelMenu(entry, draft.surface, {
    ...(currentModel ? { model: currentModel } : {}),
    ...argumentsView.choices.options
  }).descriptors.find((row) => row.id === 'effort')
  const sharedEffort =
    agentPickerUsesComposerModelMenu(entry, draft.surface) &&
    !(
      draft.surface === 'terminal' &&
      !entry.textGeneration &&
      terminalIgnoresEffort(entry, currentModel)
    )
      ? effort
      : undefined
  const rows: SessionOptionDescriptor[] = options
    .filter((option) => !sharedEffort || option.id !== 'effort')
    .map((option) => {
      const effortInArguments =
        entry.textGeneration?.effortInArguments &&
        (!draft.textChanges?.includes('effort') || entry.textGeneration.effortArgumentsUnrecognized)
      const liveModel = models.find((model) => model.id === currentModel)
      const current =
        argumentsView.choices.options?.[option.id] ??
        // Settings saved before Ultracode was a choice of its own hold it as the level.
        (option.id === 'ultracode' && argumentsView.choices.options?.effort === ULTRACODE_EFFORT
          ? 'true'
          : undefined) ??
        (currentModel &&
        !defaultsPending &&
        (!draft.delegated?.includes(option.id) || option.id === 'serviceTier')
          ? option.kind.type === 'boolean'
            ? String(option.kind.defaultValue)
            : option.id === 'effort'
              ? liveModel?.defaultEffort
              : option.kind.defaultIsCliDefault
                ? option.kind.defaultValue
                : undefined
          : undefined)
      if (argumentsView.context.analysis.opaqueKeys.has(option.id)) {
        return argumentsOwnedRow(option.id, option.label, option.category, t)
      }
      const valueKnown =
        current !== undefined ||
        (option.id === 'serviceTier' &&
          entry.catalog.origin !== 'unknown' &&
          Boolean(liveModel?.serviceTiers?.length))
      return {
        id: option.id,
        label: option.label,
        category: option.category,
        kind:
          option.kind.type === 'boolean'
            ? { type: 'boolean', currentValue: current === 'true' }
            : {
                type: 'select',
                choices: entry.textGeneration
                  ? [
                      ...(effortInArguments
                        ? [
                            {
                              value: 'arguments',
                              label: t('agentPicker.setByArguments', 'Set by your Arguments')
                            }
                          ]
                        : []),
                      ...(entry.textGeneration.defaultLabel !== undefined ||
                      (option.id === 'effort' && liveModel && !liveModel.defaultEffort)
                        ? [textEffortDefaultChoice(option.kind, t)]
                        : []),
                      ...option.kind.choices
                    ]
                  : option.id !== 'serviceTier' &&
                      current &&
                      !option.kind.choices.some((choice) => choice.value === current)
                    ? [...option.kind.choices, { value: current, label: current }]
                    : option.kind.choices,
                currentValue: effortInArguments ? 'arguments' : current
              },
        valueSource: valueKnown ? 'default' : 'unknown',
        transport: 'agent-session',
        settable:
          !disabled &&
          !defaultsPending &&
          // A settled level the agent picks itself shows unselected but stays pickable.
          (valueKnown ||
            option.kind.type === 'select' ||
            Boolean(currentModel && draft.delegated?.includes(option.id))) &&
          (!(option.id === 'fastMode' || option.id === 'serviceTier') ||
            !entry.surfaces.includes('terminal') ||
            argumentsKnown)
      }
    })
  if (sharedEffort) {
    rows.push(
      argumentsView.context.analysis.opaqueKeys.has('effort')
        ? argumentsOwnedRow('effort', sharedEffort.label, sharedEffort.category, t)
        : {
            ...sharedEffort,
            settable: sharedEffort.settable && !disabled && !defaultsPending
          }
    )
  }
  // The live Pi session can report Off even when only Low and Medium can be set.
  if (entry.agent === 'pi' && draft.surface === 'chat' && effortDefault === false) {
    const current = draft.choices.options?.effort
    const levels = models.find((model) => model.id === currentModel)?.efforts
    if (current && levels?.length && !levels.some((level) => level.value === current)) {
      return rows.map((row) =>
        row.id === 'effort' && row.kind.type === 'select' && row.settable
          ? { ...row, kind: { ...row.kind, currentValue: current, choices: levels } }
          : row
      )
    }
  }
  const offersDefault =
    effortDefault === 'unless-known'
      ? !models.find((model) => model.id === currentModel)?.defaultEffort
      : effortDefault !== false
  return withLaunchEffortDefault(rows, entry, draft, t, offersDefault)
}

export function agentLaunchSetupCatalogState(
  entry: AgentPickerEntry,
  models: readonly { id: string; hidden?: true }[],
  currentModel: string | undefined,
  surface: AgentPickerSurface,
  t: Translate = translate
) {
  const hasModels = models.some((model) => !model.hidden)
  const hasUsableModels =
    hasModels || Boolean(currentModel && !models.some((model) => model.id === currentModel))
  const catalogPending = !hasUsableModels && entry.catalogRead === 'pending'
  const settled = !hasUsableModels && !catalogPending
  const unsupported =
    settled &&
    (entry.catalogRead === 'unsupported' ||
      (!hasModels && entry.catalog.origin === 'unknown' && entry.catalogRead === undefined))
  const missing =
    !settled || unsupported
      ? null
      : entry.catalogRead === 'failed'
        ? t('agentPicker.catalogLoadFailed', 'Could not load {{agent}} models.', {
            agent: entry.label
          })
        : entry.catalog.unavailable?.reason === 'notSignedIn'
          ? t('agentPicker.catalogSignInToLoad', 'Sign in to {{agent}} to load its models.', {
              agent: entry.label
            })
          : entry.catalog.unavailable?.reason === 'cliMissing'
            ? t(
                'agentPicker.catalogInstallToLoad',
                'Install {{agent}} on this host to load its models.',
                { agent: entry.label }
              )
            : entry.catalog.unavailable ||
                ((entry.catalog.origin === 'unknown' || entry.catalog.listingInProgress) &&
                  !hasModels)
              ? t('agentPicker.catalogNotLoaded', '{{agent}} models have not loaded.', {
                  agent: entry.label
                })
              : null
  const commandRefused =
    surface === 'chat' && entry.catalog.unavailable?.reason === 'agentCommandNotRunnable'
  // Flag-only agents (Freehand) run on their own config model; never show a listing failure or loading note.
  const flagOnlyModel = agentPickerModelIsFlagOnly(entry.agent) && models.length === 0
  const catalogMessage = catalogPending
    ? t('agentPicker.catalogLoading', 'Loading models…')
    : commandRefused
      ? sayAgentSessionFailureTranslated('agentCommandNotRunnable', { agent: entry.label })
      : unsupported
        ? t(
            'agentPicker.catalogUnsupportedLaunch',
            '{{agent}} models are unavailable on this host. Your current choices still apply.',
            { agent: entry.label }
          )
        : (missing ??
          (settled && !hasModels
            ? t('agentPicker.catalogEmpty', '{{agent}} has no available models.', {
                agent: entry.label
              })
            : null))
  // Retry reads the models again in place; an empty or unsupported answer would just repeat.
  const catalogRetryable = missing !== null && !commandRefused
  return {
    hasModels,
    catalogPending,
    catalogMessage: flagOnlyModel ? null : catalogMessage,
    catalogRetryable: flagOnlyModel ? false : catalogRetryable
  }
}

export function agentLaunchSetupModelRows(
  agent: string,
  models: readonly AgentPickerModel[],
  currentModel: string | undefined,
  query: string,
  legacyExpanded: boolean,
  modelInArguments: boolean
) {
  type Row = { id: string; label: string; description?: string; legacy?: boolean; unlisted?: true }
  const sections = modelPickerSections({
    models,
    current: currentModel,
    query,
    expanded: legacyExpanded
  })
  const rows: Row[] = [...sections.rows]
  const shownLegacy: Row[] = sections.legacy?.rows ?? []
  // Why one keyed list: when the catalog later lists an unlisted current model, its row keeps
  // its identity, so the highlight stays on it instead of jumping to the first model.
  if (currentModel && !models.some((model) => model.id === currentModel)) {
    rows.push({
      id: currentModel,
      label: savedModelLabel(agent, currentModel),
      unlisted: true
    })
  }
  // An Arguments-owned text action has no current model row, so it starts on its default as before.
  const start =
    !modelInArguments && [...rows, ...shownLegacy].some((row) => row.id === currentModel)
      ? currentModel
      : undefined
  // Why: identical names (one model from two OMP providers) would hide which provider a pick uses.
  const details = nativeChatModelDuplicateNameDetails(
    [...rows, ...shownLegacy].map((row) => ({
      value: row.id,
      label: row.label,
      description: row.description
    })),
    (choice) => choice.label
  )
  return { rows, legacyRows: shownLegacy, legacyCount: sections.legacy?.count ?? 0, start, details }
}

/** Constant-score filter over cmdk's default matcher so local setup search preserves modelPickerSections order. */
export const agentLaunchSetupModelFilter = (
  value: string,
  query: string,
  keywords?: string[]
): number => (defaultFilter(value, query, keywords) > 0 ? 1 : 0)
