import {
  isReadOnlySessionOptionValue,
  type SessionOptionDescriptor
} from '../../../../../../src/shared/native-chat/input/native-chat-session-options'
import {
  nativeChatSessionChoiceShortLabel,
  selectedNativeChatChoice,
  type NativeChatSessionOptionSay
} from '../../../../../../src/shared/native-chat/input/session-options/native-chat-session-option-labels'

/** The effort the composer chip shows, or null when the model offers no level to switch to. */
export function composerEffortDescriptor(
  descriptors: readonly SessionOptionDescriptor[]
): SessionOptionDescriptor | null {
  const effort = descriptors.find((descriptor) => descriptor.id === 'effort')
  if (
    !effort ||
    effort.kind.type !== 'select' ||
    effort.action ||
    !effort.settable ||
    isReadOnlySessionOptionValue(effort)
  ) {
    return null
  }
  const { choices, currentValue } = effort.kind
  // A hidden level that is running still counts: the visible ones are somewhere to switch to.
  const pickable = choices.filter((choice) => !choice.hidden || choice.value === currentValue)
  return pickable.length > 1 ? effort : null
}

/** Whether the agent reported the level; a catalog default is display only, not running evidence. */
export function composerEffortReported(descriptor: SessionOptionDescriptor): boolean {
  return descriptor.valueSource !== 'unknown' && descriptor.valueSource !== 'default'
}

/** The chip's short level text; an unreported effort names the option instead of claiming a level. */
export function composerEffortChipText(
  descriptor: SessionOptionDescriptor,
  say: NativeChatSessionOptionSay
): string {
  const choice = composerEffortReported(descriptor) ? selectedNativeChatChoice(descriptor) : null
  return choice ? nativeChatSessionChoiceShortLabel(choice, say, descriptor.id) : say('effort')
}
