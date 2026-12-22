import { getAgentSessionOptionLaunchCatalog } from '../../../../shared/agent-session/options/agent-session-option-catalog'
import { TEXT_ACTION_DEFAULT_MODEL } from '../../../../shared/agent-launch/picker/agent-launch-picker-text-action'
import { agentPickerEffectiveChoices } from '../../../../shared/agent-launch/picker/agent-launch-picker-effective-choices'
import type { Translate } from '@/i18n/use-translate'
import type {
  SessionOptionDescriptor,
  SessionOptionSelectChoice
} from '../../../../shared/native-chat/input/native-chat-session-options'
import type {
  AgentPickerDraft,
  AgentPickerEntry
} from '../../../../shared/agent-launch/picker/agent-launch-picker'

/** Clearing Effort keeps the selected model, so its default is that model's inherited effort.
 *  Why short: it sits in the effort row beside every level; its name still says what it inherits. */
export function textEffortDefaultChoice(
  kind: {
    choices: readonly { value: string; label: string }[]
    defaultValue: string
  },
  t: Translate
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

/** Whether the Settings level reaches this launch when the draft names no effort. A draft model
 *  other than Settings', or a delegated effort, drops it as the launch layers do, so the agent
 *  picks its own level. */
function settingsEffortApplies(entry: AgentPickerEntry, draft: AgentPickerDraft): boolean {
  const defaults = draft.surface === 'chat' ? entry.structured : entry.terminal
  if (defaults.options?.effort === undefined) {
    return false
  }
  const { effort: _own, ...options } = draft.choices.options ?? {}
  const inherited = agentPickerEffectiveChoices(entry, {
    ...draft,
    choices: { ...draft.choices, options }
  })
  return inherited.options?.effort !== undefined
}

/** Every effort carrier except one composed into the model id is its own optional flag or session
 *  value, so omitting it runs the agent's own level. A Settings level would fill the omission. */
function launchEffortDefaultOffered(entry: AgentPickerEntry, draft: AgentPickerDraft): boolean {
  if (entry.textGeneration || settingsEffortApplies(entry, draft)) {
    return false
  }
  return (
    draft.surface === 'chat' ||
    !getAgentSessionOptionLaunchCatalog(entry.agent)?.models.some((model) =>
      model.options.some((option) => option.id === 'effort' && option.apply.composedIntoModel)
    )
  )
}

/** Leads the effort levels with Default, selected once the draft delegates effort to the agent. */
export function withLaunchEffortDefault(
  rows: SessionOptionDescriptor[],
  entry: AgentPickerEntry,
  draft: AgentPickerDraft,
  t: Translate,
  offered = true
): SessionOptionDescriptor[] {
  if (!offered || !launchEffortDefaultOffered(entry, draft)) {
    return rows
  }
  return rows.map((row) =>
    row.id !== 'effort' ||
    row.kind.type !== 'select' ||
    !row.kind.choices.length ||
    row.kind.choices.some((choice) => choice.value === 'arguments')
      ? row
      : {
          ...row,
          kind: {
            ...row.kind,
            choices: [
              {
                value: TEXT_ACTION_DEFAULT_MODEL,
                label: t('agentPicker.effortDefault', 'Default')
              },
              ...row.kind.choices
            ],
            currentValue: draft.delegated?.includes('effort')
              ? TEXT_ACTION_DEFAULT_MODEL
              : row.kind.currentValue
          }
        }
  )
}
