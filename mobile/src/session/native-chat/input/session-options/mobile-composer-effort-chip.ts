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
  return effort.kind.choices.filter((choice) => !choice.hidden).length > 1 ? effort : null
}

/** The chip's short level text; an unreported effort names the option instead of claiming a level. */
export function composerEffortChipText(
  descriptor: SessionOptionDescriptor,
  say: NativeChatSessionOptionSay
): string {
  const choice = descriptor.valueSource === 'unknown' ? null : selectedNativeChatChoice(descriptor)
  return choice ? nativeChatSessionChoiceShortLabel(choice, say, descriptor.id) : say('effort')
}
