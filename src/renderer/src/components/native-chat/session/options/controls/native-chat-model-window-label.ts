import { formatContextTokenCount } from '../../../../../../../shared/native-chat/native-chat-context-usage-summary'
import type { SessionOptionDescriptor } from '../../../../../../../shared/native-chat/input/native-chat-session-options'

/** The picked model's window, where the listing states it; the pill shows it as soon as the pick lands. */
export function nativeChatModelWindowLabel(model: SessionOptionDescriptor): string | null {
  if (model.kind.type !== 'select') {
    return null
  }
  const value = model.fallbackModel ?? model.kind.currentValue
  const choice = value ? model.kind.choices.find((entry) => entry.value === value) : undefined
  return choice?.contextWindowTokens ? formatContextTokenCount(choice.contextWindowTokens) : null
}
