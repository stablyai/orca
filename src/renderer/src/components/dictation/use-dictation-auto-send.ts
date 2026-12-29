import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { dictationAutoSendDelayMs } from '#shared/speech/dictation/dictation-auto-send'
import type { DictationState } from '#shared/speech/speech-types'
import { canStartDictation, type DictationSession } from './dictation-session-machine'
import type { DictationKeptRecording } from './dictation-kept-recording'
import {
  isAppActive,
  isRecordingKeptAsDraft,
  keepRecordingAsDraft,
  watchComposerTakeover,
  watchRecordingForTakeover
} from './dictation-composer-takeover'
import { isElementVisible } from './dictation-pill-anchor'

export type DictationAutoSendCountdown = { deadline: number; delayMs: number }

// A frame whose feed is still out this long after the deadline counts as lost.
const FEEDS_SETTLE_GRACE_MS = 1000

/** The countdown's send on its way through the composer's render; either call ends the takeover watch. */
export type AutoSendHandoff = {
  /** True once, when the render reaches it and no one took over meanwhile. */
  claim: () => boolean
  /** The composer went away or replaced it before the render did. */
  dispose: () => void
}

const composerAutoSends = new WeakMap<HTMLElement, (handoff: AutoSendHandoff) => void>()
// The owner's hook for a composer that stops taking automatic sends, or now sends somewhere else.
let composerAutoSendRevoked: ((root: HTMLElement) => void) | null = null

/** Lets "Send when dictation ends" press this composer's Send; returns the unregister. */
export function offerComposerAutoSend(
  root: HTMLElement,
  autoSend: (handoff: AutoSendHandoff) => void
): () => void {
  composerAutoSends.set(root, autoSend)
  composerAutoSendRevoked?.(root)
  return () => {
    if (composerAutoSends.get(root) === autoSend) {
      composerAutoSends.delete(root)
    }
    composerAutoSendRevoked?.(root)
  }
}

type AutoSendWatch = {
  run: number
  kept: DictationKeptRecording
  root: HTMLElement
  /** False once the user took over, the run was dropped, or its send was claimed. */
  live: boolean
  endCountdown: (() => void) | null
  /** The send is waiting for the composer's render, so the watch outlives the session. */
  handedOff: boolean
  stopWatching: () => void
}

// Read again when the send is claimed: anything may have changed since Stop.
function stillSends(watch: AutoSendWatch): boolean {
  const voice = useAppStore.getState().settings?.voice
  return (
    watch.live &&
    !watch.kept.cutOff &&
    !isRecordingKeptAsDraft(watch.kept) &&
    voice?.enabled === true &&
    voice.autoSendAfterDictation === true &&
    composerAutoSends.has(watch.root) &&
    isElementVisible(watch.root)
  )
}

/** "Send when dictation ends": from Stop, a countdown in the pill, then the composer's own Send. */
export function useDictationAutoSend(keptRef: RefObject<DictationKeptRecording | null>) {
  const autoSendRef = useRef<AutoSendWatch | null>(null)
  const [autoSend, setAutoSend] = useState<DictationAutoSendCountdown | null>(null)
  const autoSendOn = useAppStoreKey(
    'settings',
    (settings) =>
      settings?.voice?.enabled === true && settings.voice.autoSendAfterDictation === true
  )

  /** Keeps the dictated draft unsent; true when the countdown was showing, so the finished session can end now. */
  const takeOverAutoSend = useCallback((): boolean => {
    const watch = autoSendRef.current
    if (!watch?.live) {
      return false
    }
    watch.live = false
    watch.stopWatching()
    const countingDown = watch.endCountdown !== null
    watch.endCountdown?.()
    return countingDown
  }, [])

  useEffect(() => {
    if (!autoSendOn) {
      takeOverAutoSend()
    }
  }, [autoSendOn, takeOverAutoSend])

  useEffect(() => {
    composerAutoSendRevoked = (root) => {
      const kept = keptRef.current
      if (kept?.target?.kind === 'composer' && kept.target.root === root) {
        keepRecordingAsDraft(kept)
      }
      if (autoSendRef.current?.root === root) {
        takeOverAutoSend()
      }
    }
    return () => {
      composerAutoSendRevoked = null
      watchRecordingForTakeover(null, false)
      takeOverAutoSend()
      autoSendRef.current = null
    }
  }, [keptRef, takeOverAutoSend])

  const endCountdown = useCallback(() => autoSendRef.current?.endCountdown?.(), [])

  /** The session is gone; a send already handed to the composer still lands. */
  const dropAutoSend = useCallback(() => {
    watchRecordingForTakeover(null, false)
    if (!autoSendRef.current?.handedOff) {
      takeOverAutoSend()
      autoSendRef.current = null
    }
  }, [takeOverAutoSend])

  // Only a chat composer that sends on its own, still focused in the active app when dictation stops.
  const watchFromStop = useCallback(
    ({ run, sessionId }: DictationSession): void => {
      takeOverAutoSend()
      autoSendRef.current = null
      const voice = useAppStore.getState().settings?.voice
      const kept = keptRef.current
      const target = kept?.target
      if (
        sessionId === null ||
        kept === null ||
        kept.cutOff ||
        isRecordingKeptAsDraft(kept) ||
        !voice?.enabled ||
        !voice.autoSendAfterDictation ||
        target?.kind !== 'composer' ||
        !composerAutoSends.has(target.root) ||
        !target.root.contains(document.activeElement) ||
        !isAppActive()
      ) {
        return
      }
      const watch: AutoSendWatch = {
        run,
        kept,
        root: target.root,
        live: true,
        endCountdown: null,
        handedOff: false,
        stopWatching: () => {}
      }
      watch.stopWatching = watchComposerTakeover(target.root, takeOverAutoSend)
      autoSendRef.current = watch
    },
    [keptRef, takeOverAutoSend]
  )

  /** Counts down if this run is still watched; resolves to the send to queue, or null when it ended early. */
  const countDown = useCallback((run: number): Promise<(() => void) | null> => {
    const watch = autoSendRef.current
    if (watch?.run !== run || !watch.live) {
      return Promise.resolve(null)
    }
    const dispose = (): void => {
      watch.live = false
      watch.stopWatching()
      if (autoSendRef.current === watch) {
        autoSendRef.current = null
      }
    }
    const handoff: AutoSendHandoff = {
      claim: () => {
        const wanted = stillSends(watch)
        dispose()
        return wanted
      },
      dispose
    }
    const delayMs = dictationAutoSendDelayMs(useAppStore.getState().settings?.voice)
    // A frame lost after Stop marks the recording cut off once its feed settles; Enter and Send don't wait.
    const whole = watch.kept.feeds.settled(delayMs + FEEDS_SETTLE_GRACE_MS)
    setAutoSend({ deadline: performance.now() + delayMs, delayMs })
    return new Promise<(() => void) | null>((resolve) => {
      const timer = window.setTimeout(() => {
        void whole.then((settled) => {
          const send = composerAutoSends.get(watch.root)
          if (!settled || !send || !stillSends(watch)) {
            dispose()
            resolve(null)
            return
          }
          resolve(() => {
            watch.handedOff = true
            send(handoff)
          })
        })
      }, delayMs)
      watch.endCountdown = () => {
        window.clearTimeout(timer)
        resolve(null)
      }
    }).finally(() => {
      watch.endCountdown = null
      setAutoSend(null)
    })
  }, [])

  /** A new dictation may also start during the countdown, which it takes over. */
  const canStart = useCallback(
    (phase: DictationState) =>
      canStartDictation(phase) || Boolean(autoSendRef.current?.endCountdown),
    []
  )

  return {
    autoSend,
    takeOverAutoSend,
    endCountdown,
    dropAutoSend,
    watchFromStop,
    countDown,
    canStart
  }
}
