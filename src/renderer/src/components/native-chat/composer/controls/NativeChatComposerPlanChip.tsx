import { useCallback, useMemo } from 'react'
import { PencilRuler } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import {
  isAgentSessionInteractionMode,
  type AgentSessionInteractionMode
} from '../../../../../../shared/agent-session/options/permissions/agent-session-interaction-mode'
import type { NativeChatStructuredComposerTransport } from '../submit/native-chat-structured-composer-transport'
import { useNativeChatViewGuard } from '../../pane/ownership/native-chat-view-memory'
import { NativeChatPendingIcon } from '../../queue/NativeChatPendingIcon'
import { runSessionOptionSurfaceCall } from '../../session/options/controls/native-chat-session-option-surface-call'
import { composerEditorHasFocus } from '../focus/native-chat-picker-focus-return'
import { NativeChatComposerModeChip } from './NativeChatComposerModeChip'

const MODE_SWITCH_TIMEOUT_MS = 10_000

export function useNativeChatPlanMode(transport?: NativeChatStructuredComposerTransport) {
  const [pending, setPending, readPending] = useNativeChatViewGuard<
    'switching' | 'send-held' | null
  >(transport ? 'plan-mode' : undefined, null)
  const surface = transport?.optionsSurface
  const snapshot = transport?.optionSnapshot
  const setMode = useCallback(
    (mode: AgentSessionInteractionMode) => {
      if (readPending() !== null || !surface?.admits?.('interactionMode', mode)) {
        return false
      }
      runSessionOptionSurfaceCall(
        'switching',
        setPending,
        () => surface.setOption('interactionMode', mode),
        MODE_SWITCH_TIMEOUT_MS
      )
      return true
    },
    [readPending, setPending, surface]
  )
  const holdSendForMode = useCallback(() => {
    if (readPending() === null) {
      return false
    }
    setPending('send-held')
    return true
  }, [readPending, setPending])
  const control = useMemo(() => {
    const descriptor = snapshot?.find((entry) => entry.id === 'interactionMode')
    if (
      !surface?.admits ||
      descriptor?.transport !== 'agent-session' ||
      descriptor.kind.type !== 'select'
    ) {
      return null
    }
    const { choices, currentValue } = descriptor.kind
    if (
      !isAgentSessionInteractionMode(currentValue) ||
      !choices.some(({ value }) => value === 'default') ||
      !choices.some(({ value }) => value === 'plan')
    ) {
      return null
    }
    const active = currentValue === 'plan'
    return {
      active,
      pending: pending !== null,
      sendHeld: pending === 'send-held',
      disabled: !descriptor.settable || pending !== null,
      toggle: () => setMode(active ? 'default' : 'plan')
    }
  }, [snapshot, pending, setMode, surface])
  return { control, pending: pending !== null, holdSendForMode, setMode }
}

export type NativeChatPlanModeControl = ReturnType<typeof useNativeChatPlanMode>['control']

export function NativeChatComposerPlanChip({
  control,
  focusComposer,
  onOverflowToggle
}: {
  control: NonNullable<NativeChatPlanModeControl>
  focusComposer?: () => void
  onOverflowToggle?: (returnToComposer: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { active, disabled, pending, toggle } = control
  const label = t('components.native-chat.composer.planMode', 'Plan')
  const iconSize = active ? 'size-3' : 'size-3.5'
  return (
    <NativeChatComposerModeChip
      active={active}
      label={active || onOverflowToggle ? label : undefined}
      aria-label={label}
      aria-pressed={active}
      aria-busy={pending || undefined}
      aria-disabled={disabled || undefined}
      actionLabel={
        active
          ? t('components.native-chat.composer.exitPlanMode', 'Exit plan mode')
          : t('components.native-chat.composer.enterPlanMode', 'Switch to plan mode')
      }
      onMouseDown={(event) => {
        if (event.button === 0 && composerEditorHasFocus(event.currentTarget)) {
          event.preventDefault()
        }
      }}
      onClick={(event) => {
        if (!disabled && toggle()) {
          const fromPointer = event.detail > 0
          if (onOverflowToggle) {
            onOverflowToggle(fromPointer)
          } else if (fromPointer && !composerEditorHasFocus(event.currentTarget)) {
            focusComposer?.()
          }
        }
      }}
    >
      <NativeChatPendingIcon pending={pending} delayMs={500} className={iconSize}>
        <PencilRuler aria-hidden className={iconSize} />
      </NativeChatPendingIcon>
    </NativeChatComposerModeChip>
  )
}
