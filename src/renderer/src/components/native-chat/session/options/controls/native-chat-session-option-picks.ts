import { sortNativeChatSessionOptions } from '../../../../../../../shared/native-chat/input/session-options/native-chat-session-option-snapshot'
import type {
  SessionOptionDescriptor,
  SessionOptionValue
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import type { NativeChatHarnessSwitchControl } from '../structured/use-native-chat-harness-switch'

// Retain missing rows disabled for this visit so model changes cannot slide the picker under the pointer.
export function withEarlierRows(
  earlier: readonly SessionOptionDescriptor[],
  current: readonly SessionOptionDescriptor[]
): readonly SessionOptionDescriptor[] {
  const gone = earlier.filter((row) => !current.some((option) => option.id === row.id))
  return gone.length === 0 ? current : sortNativeChatSessionOptions([...current, ...gone])
}

/** A descriptor write in flight; its value shows until it settles. */
export type PendingPick = { id: string; value?: SessionOptionValue }
export const NO_PENDING_PICKS: ReadonlyMap<string, PendingPick> = new Map()

// Show pending picks in place while open; refusal restores the host snapshot.
export function withPendingValue(
  descriptor: SessionOptionDescriptor,
  pending: PendingPick | null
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

export function nativeChatPickerOptions(
  snapshot: readonly SessionOptionDescriptor[],
  pending: ReadonlyMap<string, PendingPick>,
  agent?: string,
  harnessSwitch?: NativeChatHarnessSwitchControl | null
): SessionOptionDescriptor[] {
  const codexChat = harnessSwitch
    ? harnessSwitch.activeAgent === 'codex' && harnessSwitch.selectedAgent === 'codex'
    : agent === 'codex'
  return sortNativeChatSessionOptions(snapshot)
    .filter(
      (descriptor) =>
        descriptor.id !== 'interactionMode' &&
        (descriptor.id !== 'cyberAccessProgram' ||
          (codexChat && descriptor.transport === 'agent-session'))
    )
    .map((descriptor) => withPendingValue(descriptor, pending.get(descriptor.id) ?? null))
}
