import type { NativeChatContextUsageSummary } from '#shared/native-chat/native-chat-context-usage-summary'
import type {
  SessionOptionDescriptor,
  SessionOptionsSurface,
  SessionOptionValue
} from '#shared/native-chat/input/native-chat-session-options'
import type { NativeChatOptionPickerRequest } from './native-chat-option-picker-request'
import type { NativeChatHarnessSwitchControl } from '../structured/use-native-chat-harness-switch'

export type NativeChatSessionOptionPickersProps = {
  stepEffortRef?: React.Ref<(direction: 1 | -1) => boolean>
  surface: SessionOptionsSurface | null
  snapshot: SessionOptionDescriptor[]
  isWorking: boolean
  pickerRequest?: NativeChatOptionPickerRequest | null
  /** Where focus lands after a visit that changed something; see `useNativeChatPickerFocusReturn`. */
  focusComposer?: () => void
  /** Present on structured chats that can switch harnesses in place. */
  harnessSwitch?: NativeChatHarnessSwitchControl | null
  /** The chat's agent, whose logo the compact pill shows when no switch picks another. */
  agent?: string
  /** Current session context usage and spend, used to warn before expensive model switches. */
  contextUsage?: NativeChatContextUsageSummary | null
  /** Runs `/compact` on the active session when the user chooses to compact before switching. */
  onCompactBeforeSwitch?: () => Promise<boolean> | void
  /** Clears/starts fresh on the active session before switching models. */
  onStartFreshBeforeSwitch?: () => Promise<boolean> | void
  /** Fixtures only: open the popover on initial mount. */
  defaultOpen?: boolean
}

/** A descriptor write in flight; its value shows until it settles. */
export type PendingSessionOptionPick = { id: string; value?: SessionOptionValue }

export const NO_PENDING_SESSION_OPTION_PICKS: ReadonlyMap<string, PendingSessionOptionPick> =
  new Map()

// Show pending picks in place while open; refusal restores the host snapshot.
export function withPendingSessionOptionValue(
  descriptor: SessionOptionDescriptor,
  pending: PendingSessionOptionPick | null
): SessionOptionDescriptor {
  if (pending?.id !== descriptor.id) {
    return descriptor
  }
  const { kind } = descriptor
  if (kind.type === 'select' && typeof pending.value === 'string') {
    return {
      ...descriptor,
      valueSource: 'dispatched',
      kind: { ...kind, currentValue: pending.value }
    }
  }
  if (kind.type === 'boolean' && typeof pending.value === 'boolean') {
    return {
      ...descriptor,
      valueSource: 'dispatched',
      kind: { ...kind, currentValue: pending.value }
    }
  }
  return descriptor
}
