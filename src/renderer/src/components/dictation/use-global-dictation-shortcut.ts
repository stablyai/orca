import { useCallback, useEffect, useEffectEvent, useRef } from 'react'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { isShortcutManagedByDesktop } from '../../../../shared/global-shortcuts/desktop-managed-shortcuts'
import type { GlobalShortcutEdge } from '../../../../shared/global-shortcuts/global-shortcut-status'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  canStartDictation,
  isDictationUnderway,
  type DictationSession
} from './dictation-session-machine'
import {
  dictationShortcutMode,
  dictationShortcutPressAction,
  dictationShortcutReleaseStops,
  type DictationShortcutMode
} from '../../../../shared/speech/dictation/dictation-shortcut-mode'

type GlobalDictationShortcutOptions = {
  /** The controller's session; its run changes with every start and drop. */
  sessionRef: { readonly current: DictationSession }
  /** A start still waiting on the speech model check. */
  hasPendingStart: () => boolean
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
  /** The session's run at the press; the start it triggers is the next run. */
  runAtPress: number
}

// A press this soon after the last one is the desktop repeating a held key, not a new press.
const REPEAT_GAP_MS = 150

/** Runs the desktop-reported shortcut with the in-window mode rules; isHolding covers both. */
export function useGlobalDictationShortcut({
  sessionRef,
  hasPendingStart,
  startDictation,
  stopDictation,
  toggleDictation,
  isWindowHolding
}: GlobalDictationShortcutOptions): { isHolding: () => boolean } {
  const activePressRef = useRef<ActivePress | null>(null)
  const voice = useAppStoreKey('settings', (settings) => settings?.voice)
  const mode = dictationShortcutMode(voice)
  const enabled = isShortcutManagedByDesktop('voice.dictation', { voice }, getShortcutPlatform())
  const start = useEffectEvent(() => void startDictation())
  const stop = useEffectEvent(() => void stopDictation())
  const toggle = useEffectEvent(() => toggleDictation())
  const canStart = useEffectEvent(() => canStartDictation(sessionRef.current.phase))
  const isUnderway = useEffectEvent(() => isDictationUnderway(sessionRef.current.phase))
  const runNow = useEffectEvent(() => sessionRef.current.run)
  const startPending = useEffectEvent(() => hasPendingStart())

  const endPress = useEffectEvent((releasedAt: number) => {
    const press = activePressRef.current
    activePressRef.current = null
    // The press keeps the mode it started under, so a mode switch ends it by the old rules.
    if (
      !press?.startedDictation ||
      !dictationShortcutReleaseStops(press.mode, true, releasedAt - press.pressedAt)
    ) {
      return
    }
    // A release ends only this press's recording, or drops its start still waiting on the model
    // check; a recording started another way meanwhile has a later run and keeps running.
    const run = runNow()
    if (run === press.runAtPress + 1 || run === press.runAtPress) {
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
    const press: ActivePress = {
      mode,
      pressedAt: now,
      lastPressAt: now,
      startedDictation: false,
      runAtPress: runNow()
    }
    activePressRef.current = press
    // Auto: a tap while the first one's start still waits takes it back, as the toggle path does.
    if (mode === 'auto' && startPending()) {
      toggle()
      return
    }
    const action = dictationShortcutPressAction(mode, isUnderway())
    if (action === 'toggle') {
      toggle()
    } else if (action === 'stop') {
      stop()
    } else if (canStart()) {
      press.startedDictation = true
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
    // Turning the setting off or switching modes ends a held press as held until now, so its recording stops.
    return () => {
      unsubscribe()
      endPress(performance.now())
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
