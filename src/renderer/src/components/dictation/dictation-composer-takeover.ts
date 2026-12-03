import type { DictationKeptRecording } from './dictation-kept-recording'

// Dictation inserts through editor commands, which fire no DOM input, so any trusted input or composition is the user's.
const COMPOSER_TAKEOVER_EVENTS = [
  'keydown',
  'paste',
  'drop',
  'compositionstart',
  'compositionupdate',
  'compositionend',
  'input',
  'focusout'
]
const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta'])
/** The pill and the composer's mic, which end a recording without taking it over. */
const DICTATION_CONTROL_SELECTOR = '[data-dictation-control]'

// Recordings that lose auto-send: their composer's destination changed, or the user took over while they listened.
const draftOnlyRecordings = new WeakSet<DictationKeptRecording>()

export function keepRecordingAsDraft(kept: DictationKeptRecording): void {
  draftOnlyRecordings.add(kept)
}

export function isRecordingKeptAsDraft(kept: DictationKeptRecording): boolean {
  return draftOnlyRecordings.has(kept)
}

export function isAppActive(): boolean {
  return document.visibilityState === 'visible' && document.hasFocus()
}

/** Calls onTakeover when the user edits, presses anywhere `isTakeoverPress` allows, or leaves the composer or app. */
function watchComposerTakeover(
  root: HTMLElement,
  onTakeover: () => void,
  isTakeoverPress: (event: Event) => boolean = () => true
): () => void {
  const listening = new AbortController()
  const options = { capture: true, signal: listening.signal }
  const onComposerEvent = (event: Event): void => {
    const notTakeover =
      !event.isTrusted ||
      (event instanceof KeyboardEvent && MODIFIER_KEYS.has(event.key)) ||
      (event instanceof FocusEvent &&
        event.relatedTarget instanceof Node &&
        root.contains(event.relatedTarget))
    if (!notTakeover) {
      onTakeover()
    }
  }
  const onAppLeave = (): void => {
    if (!isAppActive()) {
      onTakeover()
    }
  }
  for (const type of COMPOSER_TAKEOVER_EVENTS) {
    root.addEventListener(type, onComposerEvent, options)
  }
  // Caret clicks, suggestion picks and clicks elsewhere fire none of the composer's own events.
  document.addEventListener(
    'pointerdown',
    (event) => {
      if (isTakeoverPress(event)) {
        onTakeover()
      }
    },
    options
  )
  window.addEventListener('blur', onAppLeave, options)
  document.addEventListener('visibilitychange', onAppLeave, options)
  return () => listening.abort()
}

let stopWatchingRecording: (() => void) | null = null

/** Watches a recording from its start until its session ends (null stops it): typing or leaving meanwhile keeps its words a draft. */
export function watchRecordingForTakeover(
  kept: DictationKeptRecording | null,
  autoSendOn: boolean
): void {
  stopWatchingRecording?.()
  stopWatchingRecording = null
  const target = kept?.target
  if (kept && !autoSendOn) {
    // Unwatched until now, so turning the setting on before Stop must not send it.
    keepRecordingAsDraft(kept)
  } else if (kept && target?.kind === 'composer') {
    // The pill's and the mic's presses stop the recording; any other press takes it over.
    stopWatchingRecording = watchComposerTakeover(
      target.root,
      () => keepRecordingAsDraft(kept),
      (event) =>
        !(event.target instanceof Element && event.target.closest(DICTATION_CONTROL_SELECTOR))
    )
  }
}

/** One recording's automatic send, from Stop until it sends or the user takes over. */
export type AutoSendWatch = {
  run: number
  root: HTMLElement
  /** False once the user took over, the run was dropped, or its send was claimed. */
  live: boolean
  endCountdown: (() => void) | null
  /** The send is waiting for the composer's render, so the watch outlives the session. */
  handedOff: boolean
  stopWatching: () => void
}

export function watchForComposerTakeover(
  run: number,
  root: HTMLElement,
  onTakeover: () => void
): AutoSendWatch {
  return {
    run,
    root,
    live: true,
    endCountdown: null,
    handedOff: false,
    stopWatching: watchComposerTakeover(root, onTakeover)
  }
}
