import { isEnterOrUnknownCode } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import type { KeybindingPlatform } from '../../../../../../shared/keybindings/types'
import {
  capturePendingTerminalImeCompositionSessions,
  hasPendingTerminalImeComposition,
  XTERM_COMPOSITION_SESSION_END_EVENT
} from './terminal-ime-composition-route'

export const TERMINAL_IME_DEFERRED_NEWLINE_FALLBACK_MS = 200

/** Wait only for already-open compositions; later ones must not overtake this input. Newlines allow a fallback; indefinite cursor-chord waits need disposal because early send corrupts preedit and missing compositionend otherwise leaks a stale send. */
export function sendTerminalInputAfterComposition(
  terminalElement: HTMLElement | null | undefined,
  send: () => void,
  options?: { fallbackMs?: number | null }
): () => void {
  if (!terminalElement) {
    const immediateTimer = window.setTimeout(send, 0)
    return () => window.clearTimeout(immediateTimer)
  }

  const fallbackMs =
    options?.fallbackMs === null
      ? null
      : (options?.fallbackMs ?? TERMINAL_IME_DEFERRED_NEWLINE_FALLBACK_MS)
  let done = false
  const capturedSessions = capturePendingTerminalImeCompositionSessions(terminalElement)

  const stopWaiting = (): void => {
    if (done) {
      return
    }
    done = true
    terminalElement.removeEventListener('compositionend', onCompositionEnd)
    terminalElement.removeEventListener(
      XTERM_COMPOSITION_SESSION_END_EVENT,
      onCompositionSessionEnd
    )
    if (fallbackTimer !== undefined) {
      window.clearTimeout(fallbackTimer)
    }
  }

  const finish = (): void => {
    if (done) {
      return
    }
    stopWaiting()
    // xterm flushes the committed glyph after compositionend.
    window.setTimeout(send, 0)
  }

  const finishAfterPendingComposition = (): void => {
    if (!hasPendingTerminalImeComposition(terminalElement, capturedSessions)) {
      finish()
    }
  }
  const onCompositionEnd = (): void => finishAfterPendingComposition()
  const onCompositionSessionEnd = (): void => finishAfterPendingComposition()
  terminalElement.addEventListener('compositionend', onCompositionEnd)
  terminalElement.addEventListener(XTERM_COMPOSITION_SESSION_END_EVENT, onCompositionSessionEnd)
  const fallbackTimer = fallbackMs === null ? undefined : window.setTimeout(finish, fallbackMs)

  return stopWaiting
}

export type TerminalImeDeferredNewlineSender = {
  defer: (
    enter: TerminalImeKeyIdentity,
    terminalElement: HTMLElement | null | undefined,
    send: () => void
  ) => void
  absorbRedispatchedEnter: (enter: TerminalImeKeyIdentity) => boolean
  releaseRedispatchedEnter: (
    enter: TerminalImeKeyIdentity,
    originatingEnter?: TerminalImeKeyIdentity
  ) => void
  clearRedispatchedEnters: () => void
}

export type TerminalImeKeyIdentity = Pick<KeyboardEvent, 'code' | 'timeStamp'>

export type TerminalImeModifiedEnterKind = 'shift' | 'ctrl'

export type TerminalImeModifiedEnterChord = TerminalImeKeyIdentity & {
  kind: TerminalImeModifiedEnterKind
  terminalModifierKeyDownObserved?: boolean
}

export type TerminalImeModifiedEnterChordOwner = {
  claim: (chord: TerminalImeModifiedEnterChord) => boolean
  absorb: (chord: TerminalImeModifiedEnterChord) => boolean
  ownsRedispatchedEnter: () => boolean
  release: (chord: TerminalImeModifiedEnterChord) => TerminalImeModifiedEnterChord | null
  releaseForEnterKeyUp: () => TerminalImeModifiedEnterChord | null
  clear: () => void
}

export function createTerminalImeModifiedEnterChordOwner(): TerminalImeModifiedEnterChordOwner {
  let activeChord: TerminalImeModifiedEnterChord | null = null

  return {
    claim: (chord) => {
      if (activeChord !== null) {
        return false
      }
      activeChord = chord
      return true
    },
    absorb: ({ kind }) => activeChord?.kind === kind,
    ownsRedispatchedEnter: () => activeChord?.terminalModifierKeyDownObserved === true,
    release: ({ kind }) => {
      if (activeChord?.kind === kind) {
        const releasedChord = activeChord
        activeChord = null
        return releasedChord
      }
      return null
    },
    releaseForEnterKeyUp: () => {
      const releasedChord = activeChord
      activeChord = null
      return releasedChord
    },
    clear: () => {
      activeChord = null
    }
  }
}

export function getTerminalImeModifiedEnterKind(
  event: Pick<KeyboardEvent, 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>
): TerminalImeModifiedEnterKind | null {
  if (event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
    return 'shift'
  }
  if (event.ctrlKey && !event.shiftKey && !event.metaKey && !event.altKey) {
    return 'ctrl'
  }
  return null
}

export function isTerminalImeConsumedKey(event: Pick<KeyboardEvent, 'key' | 'keyCode'>): boolean {
  return event.key === 'Process' && event.keyCode === 229
}

export function isTerminalImeProcessEnter(
  event: Pick<
    KeyboardEvent,
    'key' | 'code' | 'keyCode' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'
  >
): boolean {
  return (
    isTerminalImeConsumedKey(event) &&
    isEnterOrUnknownCode(event.code) &&
    getTerminalImeModifiedEnterKind(event) !== null
  )
}

/** macOS Chromium redispatches the real Enter after the commit only when the IME passes it through (crbug.com/48161), so the 229 keydown itself sends nothing. WebKit and Firefox never redispatch. */
export function isMacChromiumImeOwnedEnter(
  event: Pick<KeyboardEvent, 'key' | 'keyCode'>,
  platform: KeybindingPlatform
): boolean {
  return (
    platform === 'darwin' &&
    event.keyCode === 229 &&
    event.key === 'Enter' &&
    navigator.userAgent.includes('Chrome/')
  )
}

export function isTerminalImeEnterKeyUp(event: Pick<KeyboardEvent, 'key' | 'keyCode'>): boolean {
  return event.key === 'Enter' && event.keyCode === 13
}

type DeferredNewlineState = {
  inFlightSends: number
  absorbCredits: number
}

export function createTerminalImeDeferredNewlineSender(): TerminalImeDeferredNewlineSender {
  const statesByEnterCode = new Map<string, Map<number, DeferredNewlineState>>()

  const cleanUpIfSettled = (enter: TerminalImeKeyIdentity, state: DeferredNewlineState): void => {
    if (state.inFlightSends <= 0 && state.absorbCredits <= 0) {
      const statesByTimeStamp = statesByEnterCode.get(enter.code)
      statesByTimeStamp?.delete(enter.timeStamp)
      if (statesByTimeStamp?.size === 0) {
        statesByEnterCode.delete(enter.code)
      }
    }
  }

  const clearCreditsForCode = (enterCode: string): void => {
    const statesByTimeStamp = statesByEnterCode.get(enterCode)
    if (!statesByTimeStamp) {
      return
    }
    for (const [timeStamp, state] of statesByTimeStamp) {
      state.absorbCredits = 0
      cleanUpIfSettled({ code: enterCode, timeStamp }, state)
    }
  }

  return {
    defer: (enter, terminalElement, send) => {
      const statesByTimeStamp = statesByEnterCode.get(enter.code) ?? new Map()
      const state = statesByTimeStamp.get(enter.timeStamp) ?? {
        inFlightSends: 0,
        absorbCredits: 0
      }
      state.inFlightSends += 1
      state.absorbCredits += 1
      statesByTimeStamp.set(enter.timeStamp, state)
      statesByEnterCode.set(enter.code, statesByTimeStamp)
      sendTerminalInputAfterComposition(terminalElement, () => {
        state.inFlightSends -= 1
        cleanUpIfSettled(enter, state)
        send()
      })
    },
    absorbRedispatchedEnter: (enter) => {
      const state = statesByEnterCode.get(enter.code)?.get(enter.timeStamp)
      if (!state || state.absorbCredits <= 0) {
        clearCreditsForCode(enter.code)
        return false
      }
      state.absorbCredits -= 1
      cleanUpIfSettled(enter, state)
      return true
    },
    releaseRedispatchedEnter: (enter, originatingEnter) => {
      if (originatingEnter) {
        const originatingState = statesByEnterCode
          .get(originatingEnter.code)
          ?.get(originatingEnter.timeStamp)
        if (originatingState && originatingState.absorbCredits > 0) {
          originatingState.absorbCredits -= 1
          cleanUpIfSettled(originatingEnter, originatingState)

          const statesByTimeStamp = statesByEnterCode.get(enter.code) ?? new Map()
          const state = statesByTimeStamp.get(enter.timeStamp) ?? {
            inFlightSends: 0,
            absorbCredits: 0
          }
          state.absorbCredits += 1
          statesByTimeStamp.set(enter.timeStamp, state)
          statesByEnterCode.set(enter.code, statesByTimeStamp)
          return
        }
      }
      if (statesByEnterCode.get(enter.code)?.has(enter.timeStamp)) {
        // Chromium's balancing Process-key keyup is copied from the same native event.
        return
      }
      clearCreditsForCode(enter.code)
    },
    clearRedispatchedEnters: () => {
      for (const enterCode of statesByEnterCode.keys()) {
        clearCreditsForCode(enterCode)
      }
    }
  }
}
