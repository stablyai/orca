import { useMemo } from 'react'
import { PencilRuler } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type { AgentSessionInteractionMode } from '../../../../../../shared/agent-session/options/permissions/agent-session-interaction-mode'
import type {
  SessionOptionDescriptor,
  SessionOptionsSurface
} from '../../../../../../shared/native-chat/input/native-chat-session-options'
import { runSessionOptionSurfaceCall } from '../../session/options/controls/native-chat-session-option-surface-call'
import { NativeChatComposerModeChip } from './NativeChatComposerModeChip'
import { useNativeChatViewGuard } from '../../pane/ownership/native-chat-view-memory'

export function useNativeChatPlanMode({
  surface,
  snapshot,
  focusComposer
}: {
  surface: SessionOptionsSurface | null
  snapshot: readonly SessionOptionDescriptor[]
  focusComposer?: () => void
}) {
  // Kept with the chat tab: a view released while plan mode is being left returns still pending.
  const [pending, setPending, readPending] = useNativeChatViewGuard<string | null>(
    'plan-mode-exit',
    null
  )
  const descriptor = snapshot.find((entry) => entry.id === 'interactionMode')
  return useMemo(() => {
    if (!surface || descriptor?.kind.type !== 'select') {
      return null
    }
    const { currentValue, choices } = descriptor.kind
    const active = currentValue === 'plan'
    const nextMode = active ? 'default' : 'plan'
    const canToggle =
      descriptor.settable &&
      descriptor.transport === 'agent-session' &&
      (active || currentValue === 'default') &&
      choices.some(({ value }) => value === nextMode)
    const setMode = (mode: AgentSessionInteractionMode): boolean => {
      if (!descriptor.settable || readPending() !== null) {
        return false
      }
      runSessionOptionSurfaceCall(mode, setPending, () =>
        surface.setOption('interactionMode', mode)
      )
      return true
    }
    return {
      active,
      canToggle,
      disabled: !descriptor.settable || pending !== null,
      exit: (): void => {
        if (setMode('default')) {
          focusComposer?.()
        }
      },
      toggle: (): void => {
        if (canToggle) {
          setMode(nextMode)
        }
      }
    }
  }, [descriptor, focusComposer, pending, readPending, setPending, surface])
}

export function NativeChatComposerPlanChip({
  control,
  onExit
}: {
  control: ReturnType<typeof useNativeChatPlanMode>
  onExit?: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!control?.active) {
    return null
  }
  return (
    <NativeChatComposerModeChip
      icon={PencilRuler}
      label={t('components.native-chat.composer.planMode', 'Plan')}
      exitLabel={t('components.native-chat.composer.exitPlanMode', 'Exit plan mode')}
      disabled={control.disabled}
      onExit={() => {
        control.exit()
        onExit?.()
      }}
    />
  )
}
