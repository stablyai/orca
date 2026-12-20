import { useCallback, useEffect, useEffectEvent, useRef } from 'react'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { isShortcutManagedByDesktop } from '../../../../shared/global-shortcuts/desktop-managed-shortcuts'
import type { GlobalShortcutEdge } from '../../../../shared/global-shortcuts/global-shortcut-status'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import {
  dictationShortcutMode,
  dictationShortcutPressAction,
  dictationShortcutReleaseStops,
  type DictationShortcutMode
} from '../../../../shared/speech/dictation/dictation-shortcut-mode'

type GlobalDictationShortcutOptions = {
  voice: GlobalSettings['voice'] | undefined
  canStartDictation: () => boolean
  isDictationUnderway: () => boolean
  startDictation: () => Promise<void> | void
  stopDictation: () => Promise<void> | void
  toggleDictation: () => void
  /** The in-window hold, so callers get one answer for both. */
  isWindowHolding: () => boolean
}

type ActivePress = {
  mode: DictationShortcutMode
  pressedAt: number
  lastPressAt: number
  startedDictation: boolean
}

// A press this soon after the last one is the desktop repeating a held key, not a new press.
const REPEAT_GAP_MS = 150

/** Runs the desktop-reported shortcut with the in-window mode rules; isHolding covers both. */
export function useGlobalDictationShortcut({
  voice,
  canStartDictation,
  isDictationUnderway,
  startDictation,
  stopDictation,
  toggleDictation,
  isWindowHolding
}: GlobalDictationShortcutOptions): { isHolding: () => boolean } {
  const activePressRef = useRef<ActivePress | null>(null)
  const mode = dictationShortcutMode(voice)
  const enabled = isShortcutManagedByDesktop('voice.dictation', { voice }, getShortcutPlatform())
  const start = useEffectEvent(() => void startDictation())
  const stop = useEffectEvent(() => void stopDictation())
  const toggle = useEffectEvent(() => toggleDictation())
  const canStart = useEffectEvent(() => canStartDictation())
  const isUnderway = useEffectEvent(() => isDictationUnderway())

  const endPress = useEffectEvent((releasedAt: number) => {
    const press = activePressRef.current
    activePressRef.current = null
    // The press keeps the mode it started under, so a mode switch ends it by the old rules.
    if (
      press &&
      dictationShortcutReleaseStops(
        press.mode,
        press.startedDictation,
        releasedAt - press.pressedAt
      )
    ) {
      stop()
    }
  })

  const handleEdge = useEffectEvent((edge: GlobalShortcutEdge) => {
    const now = performance.now()
    if (edge === 'release') {
      endPress(now)
      return
    }
    const active = activePressRef.current
    if (active && now - active.lastPressAt < REPEAT_GAP_MS) {
      active.lastPressAt = now
      return
    }
    // The previous press's release never arrived; end it before this one.
    if (active) {
      endPress(active.lastPressAt)
    }
    const action = dictationShortcutPressAction(mode, isUnderway())
    const startedDictation = action === 'start' && canStart()
    activePressRef.current = { mode, pressedAt: now, lastPressAt: now, startedDictation }
    if (action === 'toggle') {
      toggle()
    } else if (action === 'stop') {
      stop()
    } else if (startedDictation) {
      start()
    }
  })

  useEffect(() => {
    if (!enabled) {
      return
    }
    const unsubscribe = window.api.ui.onGlobalShortcut('voice.dictation', (edge) =>
      handleEdge(edge)
    )
    // Turning the setting off or switching modes ends a held press, like losing the in-window release.
    return () => {
      unsubscribe()
      endPress(activePressRef.current?.lastPressAt ?? performance.now())
    }
  }, [enabled, mode])

  const isHolding = useCallback(
    () =>
      isWindowHolding() ||
      (activePressRef.current?.mode !== 'toggle' &&
        activePressRef.current?.startedDictation === true),
    [isWindowHolding]
  )
  return { isHolding }
}
