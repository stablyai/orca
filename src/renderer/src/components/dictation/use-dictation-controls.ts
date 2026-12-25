import { useEffect, useEffectEvent } from 'react'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { isPlainEscapeKeyEvent } from '../terminal-pane/input/keyboard/agent-interrupt-key-event'
import {
  DICTATION_CONTROL_EVENT,
  getDictationControlHoldId,
  type DictationControlAction
} from './dictation-control-events'
import type { DictationState } from '../../../../shared/speech/speech-types'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'

function isPlainEnterKeyEvent(event: KeyboardEvent): boolean {
  return (
    event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey
  )
}

type DictationControlHandlers = Omit<
  Record<DictationControlAction, () => void>,
  'start' | 'stop'
> & {
  start: (holdId?: number) => void
  stop: (holdId?: number) => void
  escCancels: () => boolean
  /** True when dictation owns this plain Enter. */
  handleEnter: (event: KeyboardEvent) => boolean
}

/** Routes the shortcut, the pill's buttons, the composer mic and Esc to the session controller. */
export function useDictationControls(
  voice: GlobalSettings['voice'] | undefined,
  phase: DictationState,
  handlers: DictationControlHandlers
): void {
  const run = useEffectEvent((action: DictationControlAction, holdId?: number) => {
    if (action === 'start') {
      handlers.start(holdId)
    } else if (action === 'stop') {
      handlers.stop(holdId)
    } else {
      handlers[action]()
    }
  })
  const escCancels = useEffectEvent(() => handlers.escCancels())
  const handleEnter = useEffectEvent((event: KeyboardEvent) => handlers.handleEnter(event))
  // A failed recording stays retryable even after voice is turned off in Settings.
  const enabled = voice?.enabled === true || phase !== 'idle'
  const mainShortcut = voice?.enabled === true && voice.dictationMode !== 'hold'

  // Main intercepts Toggle presses and Auto double taps so the chord never reaches xterm.
  useEffect(() => {
    if (!mainShortcut) {
      return
    }
    return window.api.ui.onDictationKeyDown(() => run('toggle'))
  }, [mainShortcut])

  useEffect(() => {
    if (!enabled) {
      return
    }
    const handleControl = (event: Event): void =>
      run((event as CustomEvent<DictationControlAction>).detail, getDictationControlHoldId(event))
    document.addEventListener(DICTATION_CONTROL_EVENT, handleControl)
    return () => document.removeEventListener(DICTATION_CONTROL_EVENT, handleControl)
  }, [enabled])

  // Esc cancels a dictation and goes no further, so it can't also interrupt the agent.
  useEffect(() => {
    let consumedEnter = false
    let enterFromPill = false
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Enter' && !event.repeat) {
        enterFromPill =
          event.target instanceof Element && event.target.closest('[data-dictation-pill]') !== null
      }
      if (isImeOwnedKeyboardEvent(event)) {
        return
      }
      if (isPlainEscapeKeyEvent(event) && escCancels()) {
        event.preventDefault()
        event.stopImmediatePropagation()
        run('cancel')
      } else if (event.key === 'Enter' && event.repeat && enterFromPill) {
        // Pressing a pill button can move focus to a field, which must not take the rest of the hold.
        event.preventDefault()
        event.stopImmediatePropagation()
      } else if (isPlainEnterKeyEvent(event)) {
        // Holding the finish key through transcription must not submit the resulting draft.
        if (!event.repeat) {
          consumedEnter = handleEnter(event)
        }
        if (!consumedEnter) {
          return
        }
        event.preventDefault()
        event.stopImmediatePropagation()
      }
    }
    addAppKeyListener('keydown', handleKeyDown, { first: true })
    return () => removeAppKeyListener('keydown', handleKeyDown)
  }, [])
}
