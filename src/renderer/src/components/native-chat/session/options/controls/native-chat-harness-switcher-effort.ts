import type { StructuredAgentId } from '../../../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import {
  nativeChatSessionChoiceShortLabel,
  type NativeChatSessionOptionSay
} from '../../../../../../../shared/native-chat/input/session-options/native-chat-session-option-labels'
import type { AgentPickerEntry } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import { agentSessionEffortLevels } from '../../../../../../../shared/agent-session/options/model-catalog/agent-session-effort-levels'
import {
  isReadOnlySessionOptionValue,
  type SessionOptionDescriptor
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'

// After an account switch Codex can report only the saved level while the picker still lists the model.
export function codexPickerOffersEffort(
  entry: AgentPickerEntry | undefined,
  live: readonly SessionOptionDescriptor[],
  picked: Record<string, string> | undefined,
  row: SessionOptionDescriptor
): boolean {
  if (
    entry?.agent !== 'codex' ||
    entry.catalog.origin === 'unknown' ||
    !picked?.model ||
    !picked.effort ||
    row.disabledReason ||
    !isReadOnlySessionOptionValue(row)
  ) {
    return false
  }
  const current = live.find((candidate) => candidate.id === 'model')
  if (!current?.settable || current.kind.currentValue !== picked.model || current.fallbackModel) {
    return false
  }
  const listed = entry.catalog.models.find((candidate) => candidate.id === picked.model)
  return agentSessionEffortLevels(listed)?.has(picked.effort) === true
}

/** Composer-side summary of a picked target agent before the next send commits the switch. */
export type NativeChatComposerPickedSwitch = {
  agent: StructuredAgentId
  model?: string
  effort?: string
  fastMode?: string
  serviceTier?: string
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
  const effort =
    pendingSwitch.effort && pendingSwitch.effort !== 'default'
      ? nativeChatSessionChoiceShortLabel(
          { value: pendingSwitch.effort, label: pendingSwitch.effort },
          say,
          'effort'
        )
      : ''
  const tier = pendingSwitch.serviceTier
  const fast =
    tier === undefined ? pendingSwitch.fastMode === 'true' : tier === 'fast' || tier === 'priority'
  return [effort, fast && say('fast')].filter(Boolean).join(' ')
}
