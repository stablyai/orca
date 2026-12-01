import type { AgentDedicatedChoices } from '../../../../../../../shared/agent-launch/choices/agent-launch-choices'
import type {
  AgentPickerDraft,
  AgentPickerEntry
} from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import type { AgentSessionPendingProviderSwitchSummary } from '../../../../../../../shared/agent-session/agent-session-wire'
import type { SessionOptionDescriptor } from '../../../../../../../shared/native-chat/input/native-chat-session-options'

export function switchOptionsFromChoices(
  choices: AgentDedicatedChoices
): Record<string, string> | undefined {
  const result: Record<string, string> = {}
  if (typeof choices.model === 'string' && choices.model.length > 0) {
    result.model = choices.model
  }
  if (choices.options) {
    for (const [key, value] of Object.entries(choices.options)) {
      if (typeof value === 'string' && value.length > 0) {
        result[key] = value
      }
    }
  }
  return Object.keys(result).length > 0 ? result : undefined
}

export function pendingDraftForEntry(
  entry: AgentPickerEntry,
  pendingSwitch: AgentSessionPendingProviderSwitchSummary | undefined
): AgentPickerDraft | undefined {
  if (!pendingSwitch) {
    return undefined
  }
  const options: Record<string, string> = {}
  if (pendingSwitch.effort) {
    options.effort = pendingSwitch.effort
  }
  if (pendingSwitch.fastMode) {
    options.fastMode = pendingSwitch.fastMode
  }
  if (pendingSwitch.serviceTier) {
    options.serviceTier = pendingSwitch.serviceTier
  }
  return {
    agent: entry.agent,
    surface: 'chat',
    choices: {
      ...(pendingSwitch.model ? { model: pendingSwitch.model } : {}),
      ...(Object.keys(options).length > 0 ? { options } : {})
    }
  }
}

export function isInlineHarnessOptionRow(descriptor: SessionOptionDescriptor): boolean {
  return (
    (descriptor.category === 'thought_level' && descriptor.kind.type === 'select') ||
    descriptor.id === 'fastMode' ||
    descriptor.id === 'serviceTier'
  )
}
