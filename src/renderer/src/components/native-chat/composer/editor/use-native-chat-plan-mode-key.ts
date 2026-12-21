import { useCallback, type KeyboardEvent } from 'react'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { keybindingMatchesAction } from '../../../../../../shared/keybindings/matching'
import type {
  SessionOptionDescriptor,
  SessionOptionsSurface
} from '../../../../../../shared/native-chat/input/native-chat-session-options'
import { runSessionOptionSurfaceCall } from '../../session/options/controls/native-chat-session-option-surface-call'
import { useNativeChatViewGuard } from '../../pane/ownership/native-chat-view-memory'

/** The mode the toggle switches to; null where this chat has no settable Build/Plan choice. */
function nextInteractionMode(
  snapshot: readonly SessionOptionDescriptor[]
): 'plan' | 'default' | null {
  const descriptor = snapshot.find((entry) => entry.id === 'interactionMode')
  if (descriptor?.kind.type !== 'select' || !descriptor.settable) {
    return null
  }
  const next = descriptor.kind.currentValue === 'plan' ? 'default' : 'plan'
  return descriptor.kind.choices.some((choice) => choice.value === next) ? next : null
}

/** The composer's toggle-plan-mode key; true when it took the key. */
export function useNativeChatPlanModeKey(
  {
    surface,
    snapshot
  }: { surface: SessionOptionsSurface | null; snapshot: readonly SessionOptionDescriptor[] },
  enabled: boolean
): (event: KeyboardEvent<HTMLElement>) => boolean {
  // Shares the Plan chip's guard, so a press while either change is in flight does nothing.
  const [, setPending, readPending] = useNativeChatViewGuard<string | null>('plan-mode-exit', null)
  const keybindings = useAppStoreKey('keybindings')
  return useCallback(
    (event) => {
      // The option locks while a change is in flight, but the key must stay ours or Tab moves focus.
      const pending = readPending() !== null
      const next = enabled && surface ? nextInteractionMode(snapshot) : null
      if (
        !surface ||
        !enabled ||
        (next === null && !pending) ||
        !keybindingMatchesAction('chat.togglePlanMode', event, getShortcutPlatform(), keybindings)
      ) {
        return false
      }
      event.preventDefault()
      if (!event.repeat && !pending && next !== null) {
        runSessionOptionSurfaceCall(next, setPending, () =>
          surface.setOption('interactionMode', next)
        )
      }
      return true
    },
    [enabled, surface, snapshot, keybindings, readPending, setPending]
  )
}
