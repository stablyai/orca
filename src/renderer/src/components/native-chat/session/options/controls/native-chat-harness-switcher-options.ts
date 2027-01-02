import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import type { AgentDedicatedChoices } from '#shared/agent-launch/choices/agent-launch-choices'
import type {
  AgentPickerDraft,
  AgentPickerEntry
} from '#shared/agent-launch/picker/agent-launch-picker'
import type { AgentSessionModelOption } from '#shared/agent-session/options/model-catalog/agent-session-model-option'
import {
  independentAgentModelCatalog,
  usesModelSpecificAcpEfforts
} from '#shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { codexModelProviderKey } from '#shared/agent-session/options/model-catalog/codex-provider-model'
import type { StructuredAgentId } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { StructuredAgentSessionTargetSelection } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import type {
  SessionOptionDescriptor,
  SessionOptionValue
} from '#shared/native-chat/input/native-chat-session-options'
import {
  nativeChatSessionChoiceLabel,
  nativeChatSessionChoiceShortLabel,
  type NativeChatSessionOptionSay
} from '#shared/native-chat/input/session-options/native-chat-session-option-labels'
import { translate } from '@/i18n/i18n'
import { knownContextWindows } from '#shared/agent-session/options/model-catalog/agent-session-model-context-windows'
import type { Translate } from '@/i18n/use-translate'
import { pickerConfirmsOption, withPiSessionEfforts } from './native-chat-harness-switcher-effort'

/** Composer-side summary of a picked target agent before the next send commits the switch. */
export type NativeChatComposerPickedSwitch = {
  agent: StructuredAgentId
  model?: string
  effort?: string
  contextWindow?: string
  ultracode?: string
  fastMode?: string
  serviceTier?: string
}

export function switchOptionsFromChoices(
  choices: AgentDedicatedChoices
): Record<string, string> | undefined {
  const result: Record<string, string> = {}
  for (const [key, value] of Object.entries({ model: choices.model, ...choices.options })) {
    if (typeof value === 'string' && value.length > 0) {
      result[key] = value
    }
  }
  return Object.keys(result).length > 0 ? result : undefined
}

export function switchModelLabel(
  entry: AgentPickerEntry,
  choices: AgentDedicatedChoices
): string | undefined {
  if (typeof choices.model !== 'string' || !entry.catalog || !('models' in entry.catalog)) {
    return undefined
  }
  return entry.catalog.models.find((item) => item.id === choices.model)?.label
}

// What a pick carries; other live rows (permission, mode) keep their own controls.
export const PICKED_IDS = new Set([
  'model',
  'effort',
  'contextWindow',
  'ultracode',
  'fastMode',
  'serviceTier'
])

const descriptorValue = (row: SessionOptionDescriptor): string | undefined =>
  row.kind.type === 'boolean'
    ? String(row.kind.currentValue)
    : (row.fallbackModel ?? row.kind.currentValue)

/** The dropdown's value: the pick of another agent, else the running session's own setup. */
export function harnessSwitcherValue(
  picked: StructuredAgentSessionTargetSelection | undefined,
  activeAgent: string,
  live: readonly SessionOptionDescriptor[]
): AgentPickerDraft | undefined {
  const { model, ...options } = picked
    ? (picked.options ?? {})
    : Object.fromEntries(
        live.flatMap((row) => {
          const value = descriptorValue(row)
          return value && PICKED_IDS.has(row.id) && row.valueSource !== 'unknown'
            ? [[row.id, value]]
            : []
        })
      )
  const agent = picked?.agent ?? activeAgent
  if (!isTuiAgent(agent)) {
    return undefined
  }
  return { agent, surface: 'chat', choices: { ...(model ? { model } : {}), options } }
}

/** Unset only until the session answers; an agent-chosen (Auto) or signed-out row never settles. */
export const modelRowStillLoading = (row: SessionOptionDescriptor): boolean =>
  row.kind.type === 'select' &&
  !row.kind.placeholder &&
  (row.disabledReason === 'available-after-session-start' ||
    row.disabledReason === 'models-loading')

/** Apply the running agent's picks model first so its levels apply to it. */
export function liveHarnessPick(
  picked: Record<string, string> | undefined,
  live: readonly SessionOptionDescriptor[],
  entry: AgentPickerEntry | undefined,
  modelPicked = false
): [SessionOptionDescriptor, SessionOptionValue][] {
  const newModel =
    picked?.model !== undefined &&
    live.some((row) => row.id === 'model' && descriptorValue(row) !== picked.model)
  return Object.entries(picked ?? {})
    .filter(([id]) => PICKED_IDS.has(id))
    .sort(([a], [b]) => Number(b === 'model') - Number(a === 'model'))
    .flatMap(([id, value]) => {
      const row = live.find((candidate) => candidate.id === id)
      // Why: a picked model passes even when shown; the popover's set writes it only if default or unknown.
      const repick = modelPicked && id === 'model'
      // An effort edit can carry the model from before the chat switched.
      if (
        entry?.agent === 'antigravity' &&
        id === 'model' &&
        !modelPicked &&
        row?.kind.currentValue
      ) {
        return []
      }
      if (!row || row.action || (descriptorValue(row) === value && !repick)) {
        return []
      }
      // Recheck the live menu if the chat changed while dragging. A new model has its own levels.
      if (
        entry?.agent === 'pi' &&
        id === 'effort' &&
        !newModel &&
        (row.kind.type !== 'select' || !row.kind.choices.some((choice) => choice.value === value))
      ) {
        return []
      }
      if (
        !row.settable &&
        !(repick && modelRowStillLoading(row)) &&
        !pickerConfirmsOption(entry, live, picked, row, modelPicked)
      ) {
        return []
      }
      return [[row, row.kind.type === 'boolean' ? value === 'true' : value]]
    })
}

export function mergeLiveActiveCatalog<
  T extends { agent: string; catalog: AgentPickerEntry['catalog'] }
>(
  entry: T,
  liveModel?: SessionOptionDescriptor,
  liveOptions?: readonly SessionOptionDescriptor[]
): T {
  if (liveModel?.kind.type !== 'select' || liveModel.kind.choices.length === 0) {
    return entry
  }
  const hasCatalog = entry.catalog.origin !== 'unknown'
  const currentValue = liveModel.fallbackModel ?? liveModel.kind.currentValue
  // Its own listing may lack the running model; hidden aliases lack what would fold them.
  const own = hasCatalog && independentAgentModelCatalog(entry.agent)
  const live = liveModel.kind.choices.filter((c) => c.value === currentValue || (!own && !c.hidden))
  const toChoice = ({ value, label, description }: (typeof liveModel.kind.choices)[number]) => ({
    value,
    label,
    ...(description ? { description } : {})
  })
  const liveEffortOption = liveOptions?.find((row) => row.id === 'effort')
  const liveFastOption = liveOptions?.find((row) => row.id === 'fastMode')
  const liveServiceTierOption = liveOptions?.find((row) => row.id === 'serviceTier')
  const liveEfforts =
    liveEffortOption?.kind.type === 'select' ? liveEffortOption.kind.choices.map(toChoice) : []
  const defaultEffort =
    liveEffortOption?.kind.type === 'select' && liveEffortOption.valueSource !== 'unknown'
      ? liveEffortOption.kind.currentValue
      : undefined
  const supportsFastMode = liveFastOption?.kind.type === 'boolean' ? true : undefined
  const defaultFastMode =
    liveFastOption?.kind.type === 'boolean' && liveFastOption.valueSource !== 'unknown'
      ? liveFastOption.kind.currentValue
      : undefined
  const serviceTiers =
    liveServiceTierOption?.kind.type === 'select'
      ? liveServiceTierOption.kind.choices
          .filter((choice) => choice.value !== 'default')
          .map(toChoice)
      : []
  const liveSizes = liveOptions?.find((row) => row.id === 'contextWindow')
  // A size only the listing knows has no live row to apply it, so the running model hides it.
  const contextWindows =
    liveSizes?.kind.type === 'select' ? liveSizes.kind.choices.map(toChoice) : liveOptions && []
  const defaultContextWindow =
    liveSizes?.kind.type === 'select' && liveSizes.valueSource === 'default'
      ? liveSizes.kind.currentValue
      : undefined
  const buildLiveOption = (
    choice: (typeof liveModel.kind.choices)[number]
  ): AgentSessionModelOption => {
    const isCurrent = choice.value === currentValue
    return {
      id: choice.value,
      label: choice.label,
      ...(choice.description ? { description: choice.description } : {}),
      isDefault: !hasCatalog && isCurrent,
      ...(hasCatalog && isCurrent ? { runningOnly: true as const } : {}),
      ...(isCurrent && defaultEffort ? { defaultEffort } : {}),
      efforts: isCurrent ? liveEfforts : [],
      ...(!isCurrent && usesModelSpecificAcpEfforts(entry.agent)
        ? { effortsKnown: false as const }
        : {}),
      ...(isCurrent && liveOptions?.some((row) => row.id === 'ultracode')
        ? { ultracodeAtAnyLevel: true as const }
        : {}),
      ...(isCurrent && supportsFastMode ? { supportsFastMode } : {}),
      ...(isCurrent && defaultFastMode !== undefined ? { defaultFastMode } : {}),
      ...(isCurrent && serviceTiers.length > 0 ? { serviceTiers } : {}),
      ...(isCurrent && contextWindows ? { contextWindows } : {}),
      ...(isCurrent && defaultContextWindow ? { defaultContextWindow } : {})
    }
  }
  if (entry.catalog.origin !== 'unknown') {
    const existingIds = new Set(entry.catalog.models.map((row) => row.id))
    const models = entry.catalog.models.map((row) =>
      row.id === currentValue
        ? { ...row, ...knownContextWindows({ contextWindows, defaultContextWindow }, row) }
        : row
    )
    const extras = live
      .filter((choice) => choice.value.length > 0 && !existingIds.has(choice.value))
      .map(buildLiveOption)
    const listed = entry.catalog.models.find((row) => row.id === currentValue)?.contextWindows
    return extras.length === 0 && !contextWindows?.length && !listed?.length
      ? entry
      : { ...entry, catalog: { ...entry.catalog, models: [...models, ...extras] } }
  }
  return {
    ...entry,
    catalog: {
      origin: 'live-session',
      fetchedAt: 0,
      models: live.map(buildLiveOption)
    },
    catalogRead: 'settled'
  }
}

/** The listing covers every provider; a started Codex chat can only use those its own menu has. */
function withSwitchableCodexModels(
  entry: AgentPickerEntry,
  liveModel: SessionOptionDescriptor | undefined
): AgentPickerEntry {
  if (entry.agent !== 'codex' || entry.catalog.origin === 'unknown') {
    return entry
  }
  const choices = liveModel?.kind.type === 'select' ? liveModel.kind.choices : []
  const providers = new Set(choices.map(({ value }) => codexModelProviderKey(value)))
  return {
    ...entry,
    catalog: {
      ...entry.catalog,
      models: entry.catalog.models.filter(({ id }) => {
        const provider = codexModelProviderKey(id)
        return providers.size === 0 ? !provider : providers.has(provider)
      })
    }
  }
}

export function buildHarnessSwitcherChatEntries(
  entries: AgentPickerEntry[],
  activeAgent: string,
  selectedAgent: string,
  liveEffort?: string,
  liveModel?: SessionOptionDescriptor,
  liveOptions?: readonly SessionOptionDescriptor[]
): AgentPickerEntry[] {
  const filtered = entries.filter(
    (entry) =>
      entry.surfaces.includes('chat') ||
      entry.agent === activeAgent ||
      entry.agent === selectedAgent
  )
  const listed =
    isTuiAgent(activeAgent) && !filtered.some((entry) => entry.agent === activeAgent)
      ? [
          {
            agent: activeAgent,
            label: structuredAgentLabel(activeAgent),
            rows: [],
            surfaces: ['chat'],
            defaultSurface: 'chat',
            terminal: {},
            structured: {},
            catalog: { origin: 'unknown' },
            catalogRead: 'settled'
          } satisfies AgentPickerEntry,
          ...filtered
        ]
      : filtered
  // A Default level can't be set on a running session, so its level stands in as the default.
  return listed.map((entry) => {
    if (entry.agent !== activeAgent) {
      return { ...entry, defaultSurface: 'chat', ownProviders: true }
    }
    const catalog = withSwitchableCodexModels(
      mergeLiveActiveCatalog(entry, liveModel, liveOptions),
      liveModel
    )
    const merged =
      entry.agent === 'pi' && liveOptions
        ? withPiSessionEfforts(
            catalog,
            liveModel,
            liveOptions.find((row) => row.id === 'effort')
          )
        : catalog
    // A running session with its own model list does not need defaults for a new chat.
    const useLive =
      selectedAgent === activeAgent &&
      entry.structuredDefaultsPending &&
      !independentAgentModelCatalog(entry.agent) &&
      liveModel?.settable &&
      liveModel.valueSource !== 'unknown' &&
      liveModel.kind.type === 'select' &&
      liveModel.kind.choices.length > 0
    const structured: AgentDedicatedChoices = useLive ? {} : merged.structured
    const options = liveEffort && { ...structured.options, effort: liveEffort }
    return {
      ...merged,
      defaultSurface: 'chat',
      ownProviders: true,
      surfaces: entry.surfaces.includes('chat') ? entry.surfaces : ['chat', ...entry.surfaces],
      ...(useLive ? { structuredDefaultsPending: false, structuredDefaultsUnread: true } : {}),
      structured: options ? { ...structured, options } : structured
    }
  })
}

/** The pill's options label; space-joined without dots, skipping a CLI-default pending effort. */
export function harnessSwitchOptionsLabel(
  pendingSwitch: NativeChatComposerPickedSwitch | null,
  liveOptionsLabel: string,
  say: NativeChatSessionOptionSay
): string {
  if (!pendingSwitch) {
    return liveOptionsLabel.replaceAll(' · ', ' ')
  }
  return pendingSwitch.effort && pendingSwitch.effort !== 'default'
    ? nativeChatSessionChoiceShortLabel(
        { value: pendingSwitch.effort, label: pendingSwitch.effort },
        say,
        'effort'
      )
    : ''
}

// Keep visible value text inside the accessible name for voice control (WCAG 2.5.3).
const pillAccessibleName = (title: string, value: string, t: Translate = translate): string =>
  value === title
    ? title
    : t('components.native-chat.composer.pillAccessibleName', '{{value0}} {{value1}}', {
        value0: title,
        value1: value
      })

/** Accessible name, tooltip and aria-description for the composer option trigger. */
export function sessionOptionTriggerCopy(
  switching: boolean,
  modelLabel: string,
  optionsLabel: string,
  shownAgentLabel: string | null,
  knownModel: boolean,
  pendingSwitch: NativeChatComposerPickedSwitch | null,
  pendingSwitchHint: string | null,
  effortLabel: string | null,
  modelTitle: string,
  optionsTitle: string,
  t: Translate,
  say: NativeChatSessionOptionSay
) {
  const fallback = t('components.native-chat.composer.modelAndEffort', 'Model and effort')
  if (!switching) {
    const tooltipLabel = knownModel
      ? [modelLabel, effortLabel].filter(Boolean).join(' · ')
      : fallback
    const modelName = knownModel ? pillAccessibleName(modelTitle, tooltipLabel, t) : tooltipLabel
    return {
      accessibleName: optionsLabel
        ? `${modelName}, ${pillAccessibleName(optionsTitle, optionsLabel, t)}`
        : modelName,
      tooltipLabel,
      ariaDescription: undefined
    }
  }
  const eff = pendingSwitch?.effort
  const fullEffort = pendingSwitch
    ? eff
      ? eff === 'default'
        ? t('agentPicker.effortDefault', 'Default')
        : nativeChatSessionChoiceLabel({ value: eff, label: eff }, say, 'effort')
      : null
    : effortLabel
  const agentPart = shownAgentLabel && shownAgentLabel !== modelLabel ? shownAgentLabel : null
  const visible = optionsLabel ? `${modelLabel} ${optionsLabel}` : modelLabel
  return {
    accessibleName: agentPart ? `${visible}, ${agentPart}` : visible,
    tooltipLabel:
      pendingSwitch || knownModel
        ? [modelLabel, agentPart, fullEffort].filter(Boolean).join(' · ')
        : (shownAgentLabel ?? fallback),
    ariaDescription: [fullEffort, pendingSwitchHint].filter(Boolean).join('. ') || undefined
  }
}
