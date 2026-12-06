import { useEffect, useRef } from 'react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { textFieldClaimsActionKey } from '@/lib/keyboard/text-field-shortcut-policy'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { useAppStore } from '@/store/index'
import { keybindingMatchesAction } from '../../../../../../../shared/keybindings/matching'
import {
  ModifierDoubleTapDetector,
  toModifierDoubleTapEvent
} from '../../../../../../../shared/keybindings/modifier-double-tap-detector'
import { textInputOwnsComposition } from '../../../../../../../shared/keybindings/text-input-shortcut-policy'
import { NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE } from '../../../subagents/native-chat-open-subagent'

import type { SessionOptionDescriptor } from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import { effortSliderLevels, isDefaultEffortLevel } from './native-chat-effort-levels'

const INCREASE = 'chat.increaseReasoningEffort'
const DECREASE = 'chat.decreaseReasoningEffort'
const ACTIONS = [INCREASE, DECREASE] as const

export function useCodexEffortShortcuts({
  snapshot,
  enabled,
  isWorking,
  setEffort
}: {
  snapshot: readonly SessionOptionDescriptor[]
  enabled: boolean
  isWorking: boolean
  setEffort: (descriptor: SessionOptionDescriptor, value: string) => void
}): React.RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement>(null)
  const hasBinding = useAppStore(
    ({ keybindings }) => enabled && ACTIONS.some((action) => Boolean(keybindings[action]?.length))
  )
  const step = useLatestHandler((direction: -1 | 1, repeat: boolean): boolean => {
    const effort = snapshot.find((descriptor) => descriptor.id === 'effort')
    if (
      !effort?.settable ||
      effort.action ||
      effort.kind.type !== 'select' ||
      (isWorking && effort.transport !== 'agent-session')
    ) {
      return false
    }
    const { stops } = effortSliderLevels(effort.kind.choices)
    const levels = stops.filter((choice) => !isDefaultEffortLevel(choice))
    if (levels.length === 0) {
      return false
    }
    const current = effort.kind.currentValue
    const index = levels.findIndex((choice) => choice.value === current)
    const next = levels[Math.min(levels.length - 1, Math.max(0, index + direction))]
    if (!repeat && next && next.value !== current) {
      setEffort(effort, next.value)
    }
    return true
  })
  useEffect(() => {
    const root = ref.current?.closest('[data-native-chat-root]')
    if (!hasBinding || !root || isWebClientLocation()) {
      return
    }
    const platform = getShortcutPlatform()
    const doubleTap = new ModifierDoubleTapDetector()
    const reset = (): void => doubleTap.reset()
    const onKey = (event: Event): void => {
      if (!(event instanceof KeyboardEvent)) {
        return
      }
      if (event.defaultPrevented || textInputOwnsComposition(event)) {
        reset()
        return
      }
      const detected = doubleTap.process(
        toModifierDoubleTapEvent({
          type: event.type === 'keydown' ? 'keyDown' : 'keyUp',
          code: event.code,
          key: event.key,
          shift: event.shiftKey,
          control: event.ctrlKey,
          alt: event.altKey,
          meta: event.metaKey,
          isAutoRepeat: event.repeat
        }),
        Date.now()
      )
      if (event.type !== 'keydown') {
        return
      }
      const input = detected ? { doubleTapModifier: detected.modifier } : event
      const { keybindings } = useAppStore.getState()
      const action = ACTIONS.find((id) => keybindingMatchesAction(id, input, platform, keybindings))
      if (
        !action ||
        textFieldClaimsActionKey(event, action) ||
        root.querySelector(`[${NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE}]`) ||
        !step(action === INCREASE ? 1 : -1, event.repeat)
      ) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
    }
    root.addEventListener('keydown', onKey, true)
    root.addEventListener('keyup', onKey, true)
    root.addEventListener('focusout', reset)
    window.addEventListener('blur', reset)
    return () => {
      root.removeEventListener('keydown', onKey, true)
      root.removeEventListener('keyup', onKey, true)
      root.removeEventListener('focusout', reset)
      window.removeEventListener('blur', reset)
    }
  }, [hasBinding, step])
  return ref
}
