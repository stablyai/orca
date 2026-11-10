import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { dictationAutoSendDelayMs } from '../../../../shared/orca-profiles/constants'
import type { DictationState } from '../../../../shared/speech/speech-types'
import { canStartDictation, type DictationSession } from './dictation-session-machine'
import type { DictationKeptRecording } from './dictation-kept-recording'
import { isAppActive, watchComposerTakeover } from './dictation-composer-takeover'

export type DictationAutoSendCountdown = { deadline: number; delayMs: number }

/** The countdown's send on its way through the composer's render; either call ends the takeover watch. */
export type AutoSendHandoff = {
  /** True once, when the render reaches it and no one took over meanwhile. */
  claim: () => boolean
  /** The composer went away or replaced it before the render did. */
  dispose: () => void
}

const composerAutoSends = new WeakMap<HTMLElement, (handoff: AutoSendHandoff) => void>()

/** Lets "Send when dictation ends" press this composer's Send; returns the unregister. */
export function offerComposerAutoSend(
  root: HTMLElement,
  autoSend: (handoff: AutoSendHandoff) => void
): () => void {
  composerAutoSends.set(root, autoSend)
  return () => {
    if (composerAutoSends.get(root) === autoSend) {
      composerAutoSends.delete(root)
    }
  }
}

type AutoSendWatch = {
  run: number
  root: HTMLElement
  /** False once the user took over, the run was dropped, or its send was claimed. */
  live: boolean
  endCountdown: (() => void) | null
  /** The send is waiting for the composer's render, so the watch outlives the session. */
  handedOff: boolean
  stopWatching: () => void
}

/** "Send when dictation ends": from Stop, a countdown in the pill, then the composer's own Send. */
export function useDictationAutoSend(keptRef: RefObject<DictationKeptRecording | null>) {
  const autoSendRef = useRef<AutoSendWatch | null>(null)
  const [autoSend, setAutoSend] = useState<DictationAutoSendCountdown | null>(null)
  const autoSendOn = useAppStoreKey(
    'settings',
    (settings) => settings?.voice?.enabled === true && settings.voice.autoSendAfterDictation === true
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

  useEffect(
    () => () => {
      takeOverAutoSend()
      autoSendRef.current = null
    },
    [takeOverAutoSend]
  )

  const endCountdown = useCallback(() => autoSendRef.current?.endCountdown?.(), [])

  /** The session is gone; a send already handed to the composer still lands. */
  const dropAutoSend = useCallback(() => {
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
      const target = keptRef.current?.target
      if (
        sessionId === null ||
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
        const wanted = watch.live
        dispose()
        return wanted
      },
      dispose
    }
    const delayMs = dictationAutoSendDelayMs(useAppStore.getState().settings?.voice)
    setAutoSend({ deadline: performance.now() + delayMs, delayMs })
    return new Promise<(() => void) | null>((resolve) => {
      const timer = window.setTimeout(() => {
        const send = composerAutoSends.get(watch.root)
        resolve(
          send
            ? () => {
                watch.handedOff = true
                send(handoff)
              }
            : null
        )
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
