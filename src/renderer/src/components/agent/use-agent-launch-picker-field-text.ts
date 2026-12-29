import { useMemo } from 'react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import type {
  AgentPickerDraft,
  AgentPickerEntry,
  AgentPickerModel,
  AgentPickerSurface
} from '#shared/agent-launch/picker/agent-launch-picker'
import { sayStartPageSessionOption } from '../native-chat/session/options/controls/native-chat-session-option-labels-text'
import { rowLabel } from './launch-menu/agent-menu-row-presentation'
import { agentSurfaceName } from './AgentLaunchPickerTriggerLabel'
import {
  agentLaunchSetupState,
  agentLaunchSetupSummaryParts,
  usePickedAgentModel
} from './agent-launch-setup-state'

type LaunchSummary = { model?: string; options: string[]; parts: string[] }

type ShownPick = {
  agent: AgentPickerEntry['agent'] | null
  entry: AgentPickerEntry | undefined
  surface: AgentPickerSurface | undefined
  chip: boolean
  /** Replaces the agent's name and launch summary. */
  labelOverride?: string
  /** Shown only with labelOverride. */
  overrideDetail?: string
  /** Shown while no agent is picked. */
  emptyLabel?: string
}

type FieldText = {
  label: string
  detail?: string
  /** What screen readers and voice control call the button. */
  spokenName: string
  /** Where the agent opens, as an icon at the field's right edge. */
  surfaceAside?: AgentPickerSurface
  /** The chip opens a terminal, not a chat. */
  terminalPill: boolean
}

function launchSummary(
  entry: AgentPickerEntry,
  draft: AgentPickerDraft,
  pickedModel: AgentPickerModel | undefined,
  defaultModelLabel: string | undefined,
  chosenOnly: boolean | 'options',
  chip: boolean
): LaunchSummary {
  const modelId = draft.choices.model
  const listed =
    entry.catalog.origin !== 'unknown' && entry.catalog.models.some((model) => model.id === modelId)
  const state = agentLaunchSetupState(
    pickedModel && !listed
      ? {
          ...entry,
          catalog: {
            origin: 'probe',
            fetchedAt: 0,
            models: [
              ...(entry.catalog.origin === 'unknown' ? [] : entry.catalog.models),
              pickedModel
            ]
          }
        }
      : entry,
    draft
  )
  const { model, level, fast, speedLabel } = agentLaunchSetupSummaryParts(
    entry,
    state,
    defaultModelLabel,
    chosenOnly,
    chip ? sayStartPageSessionOption : undefined
  )
  const speed = fast || chip ? speedLabel : undefined
  const options = [level, speed].filter((part): part is string => Boolean(part))
  return { model, options, parts: model ? [model, ...options] : options }
}

function fieldText(
  { agent, entry, surface, chip, labelOverride, overrideDetail, emptyLabel }: ShownPick,
  summary: LaunchSummary,
  t: Translate
): FieldText {
  const selectLabel = t('agentPicker.select', 'Select agent')
  // A form field shows the surface at its right edge, so the agent name stays plain.
  const surfaceAside = chip || labelOverride !== undefined || !agent ? undefined : surface
  const agentLabel = agent
    ? surfaceAside
      ? (entry?.label ?? getAgentLabel(agent))
      : surface === 'terminal'
        ? rowLabel({ kind: 'cli', agent }, t)
        : surface === 'chat'
          ? `${entry?.label ?? getAgentLabel(agent)} ${t('agentPicker.chatTag', '(Chat)')}`
          : (entry?.label ?? getAgentLabel(agent))
    : (emptyLabel ?? selectLabel)
  // The pill leads with the model, as a chat's does, and says when it opens a terminal instead.
  const terminalPill = chip && agent && labelOverride === undefined && surface === 'terminal'
  const label =
    labelOverride ??
    (terminalPill ? (summary.model ?? entry?.label ?? getAgentLabel(agent)) : agentLabel)
  const inTerminal = t('agentPicker.inTerminal', 'in terminal')
  const detail = labelOverride
    ? overrideDetail
    : terminalPill
      ? summary.options.join(' ')
      : agent
        ? summary.parts.join(' · ')
        : undefined
  const spokenName =
    label === selectLabel
      ? selectLabel
      : `${selectLabel}, ${[label, detail].filter(Boolean).join(' ')}${surfaceAside ? `, ${agentSurfaceName(surfaceAside, t)}` : terminalPill ? `, ${inTerminal}` : ''}`
  return { label, detail, spokenName, surfaceAside, terminalPill: Boolean(terminalPill) }
}

/** What the closed agent field says: its label, muted detail, spoken name and where the agent opens. */
export function useAgentLaunchPickerFieldText(
  pick: ShownPick & {
    draft: AgentPickerDraft | undefined
    /** No model, effort or speed to show. */
    setupDisabled: boolean | undefined
    /** Names the model while the draft picks none. */
    defaultModelLabel?: string
    /** As in agentLaunchSetupSummaryParts. */
    chosenOnly: boolean | 'options'
  }
): FieldText {
  const t = useTranslate()
  const languageRevision = useUiLanguageRevision()
  const { entry, draft, chip, setupDisabled, labelOverride, defaultModelLabel, chosenOnly } = pick
  // Why keyed on the draft's content and UI language: forms re-derive an equal draft on every
  // render, the summary rebuilds the agent's model catalog, and its labels are translated.
  const summaryKey =
    entry && draft && !setupDisabled && labelOverride === undefined
      ? JSON.stringify([languageRevision, draft])
      : null
  const pickedModel = usePickedAgentModel(
    entry?.agent,
    entry?.rows[0]?.executionHostId,
    draft?.choices.model
  )
  const summary = useMemo((): LaunchSummary => {
    if (!entry || !summaryKey) {
      return { options: [], parts: [] }
    }
    const [, parsed]: [unknown, AgentPickerDraft] = JSON.parse(summaryKey)
    return launchSummary(entry, parsed, pickedModel, defaultModelLabel, chosenOnly, chip)
  }, [entry, summaryKey, pickedModel, defaultModelLabel, chosenOnly, chip])
  return fieldText(pick, summary, t)
}
