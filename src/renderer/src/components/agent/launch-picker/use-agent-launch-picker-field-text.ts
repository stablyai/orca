import { useMemo, useSyncExternalStore } from 'react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { recomputeOn } from '@/lib/recompute-on'
import {
  readRegisteredAgentDisplayName,
  subscribeHostStructuredAgents
} from '@/runtime/native-chat/agent-catalogs/host-structured-agents'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type {
  AgentPickerDraft,
  AgentPickerEntry,
  AgentPickerModel,
  AgentPickerSurface
} from '#shared/agent-launch/picker/agent-launch-picker'
import { sayStartPageSessionOption } from '../../native-chat/session/options/controls/native-chat-session-option-labels-text'
import { rowLabel } from '../launch-menu/agent-menu-row-presentation'
import { agentSurfaceName } from '../AgentLaunchPickerTriggerLabel'
import {
  agentLaunchSetupState,
  agentLaunchSetupSummaryParts,
  usePickedAgentModel
} from '../agent-launch-setup-state'

type LaunchSummary = { model?: string; options: string[]; parts: string[] }

type ShownPick = {
  agent: string | null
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
  agentName: string | null,
  summary: LaunchSummary,
  t: Translate
): FieldText {
  const selectLabel = t('agentPicker.select', 'Select agent')
  const surfaceAside = chip || labelOverride !== undefined || !agent ? undefined : surface
  const baseLabel = entry?.label ?? agentName ?? selectLabel
  const agentLabel = !agent
    ? (emptyLabel ?? selectLabel)
    : surfaceAside
      ? baseLabel
      : surface === 'terminal' && isTuiAgent(agent)
        ? rowLabel({ kind: 'cli', agent }, t)
        : surface === 'chat'
          ? `${baseLabel} ${t('agentPicker.chatTag', '(Chat)')}`
          : baseLabel
  const terminalPill = chip && agent && labelOverride === undefined && surface === 'terminal'
  const label = labelOverride ?? (terminalPill ? (summary.model ?? baseLabel) : agentLabel)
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
      : `${selectLabel}, ${[label, detail].filter(Boolean).join(' ')}${surfaceAside ? `, ${agentSurfaceName(surfaceAside, t)}` : terminalPill ? `, ${t('agentPicker.inTerminal', 'in terminal')}` : ''}`
  return { label, detail, spokenName, surfaceAside, terminalPill: Boolean(terminalPill) }
}

/** The agent's name, also after its host renames a custom agent while the field shows it. */
function useAgentName(agent: string | null, executionHostId: string | undefined): string | null {
  const t = useTranslate()
  const customId = agent && !isTuiAgent(agent) ? agent : null
  // Hosts can use the same id for different agents, so only the picker's own host renames one.
  const registered = useSyncExternalStore(subscribeHostStructuredAgents, () =>
    customId && executionHostId
      ? readRegisteredAgentDisplayName(customId, executionHostId)
      : undefined
  )
  // Every host but a paired one uses this computer's agent settings.
  const localId = parseExecutionHostId(executionHostId)?.kind === 'runtime' ? null : customId
  const configured = useAppStoreKey(
    'settings',
    (settings) =>
      (
        settings?.customAcpAgents?.find((entry) => entry.id === localId) ??
        settings?.customCliAgents?.find((entry) => entry.id === localId)
      )?.name
  )
  const initial = agent ? recomputeOn([t], () => getAgentLabel(agent)) : null
  return registered ?? configured ?? initial
}

/** What the closed agent field says: its label, muted detail, spoken name and where the agent opens. */
export function useAgentLaunchPickerFieldText(
  pick: ShownPick & {
    executionHostId: string | undefined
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
  return fieldText(pick, useAgentName(pick.agent, pick.executionHostId), summary, t)
}
