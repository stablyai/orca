import { isHistoryTransaction } from '@tiptap/pm/history'
import type { EditorState, Transaction } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

export function flushDomObserver(view: EditorView): void {
  const obs: unknown = Reflect.get(view, 'domObserver')
  const fn: unknown = obs && typeof obs === 'object' ? Reflect.get(obs, 'forceFlush') : null
  if (typeof fn === 'function') {
    Reflect.apply(fn, obs, [true])
  }
}

// iOS keeps the old marked range through a same-task blur and refocus; only focusing another field drops it.
function refocusWithNewKeyboardSession(view: EditorView): void {
  const decoy = document.createElement('textarea')
  decoy.style.cssText = 'position:fixed;top:0;opacity:0;font-size:16px'
  view.dom.after(decoy)
  decoy.focus({ preventScroll: true })
  view.focus()
  decoy.remove()
}

function resetPromptComposition(view: EditorView): void {
  const wasFocused = document.activeElement === view.dom
  view.dom.setAttribute('data-native-chat-composition-reset', 'true')
  try {
    if (wasFocused) {
      view.dom.blur()
    }
    if (view.composing) {
      view.dom.dispatchEvent(new CompositionEvent('compositionend'))
    }
    flushDomObserver(view)
    if (wasFocused) {
      refocusWithNewKeyboardSession(view)
    }
  } finally {
    view.dom.removeAttribute('data-native-chat-composition-reset')
  }
}

// Match ProseMirror's Android composition inactivity limit without scheduling a timer for each reset.
const LATE_COMMIT_WINDOW_MS = 5000

// A keyboard may deliver a final candidate into the old marked range after Orca rewrites the draft.
export function createPromptComposition() {
  let text = ''
  let resetAt = 0
  let flush: 'reset' | 'capture' | undefined
  let confirmed = false
  let inserted: { from: number; to: number } | undefined
  let guard: 'reset' | 'edited' | undefined
  let candidate: { state: EditorState; length: number; inputPending: boolean } | undefined

  function restore(view: EditorView): void {
    if (!candidate) {
      return
    }
    flushDomObserver(view)
    if (candidate) {
      view.updateState(candidate.state)
      candidate = undefined
      inserted = undefined
      text = ''
    }
  }

  return {
    get text() {
      return text
    },
    get resetting() {
      return flush === 'reset'
    },
    get pending() {
      return !!candidate
    },
    restore,
    start(view: EditorView) {
      restore(view)
      inserted = undefined
      confirmed = true
      text = ''
    },
    update(view: EditorView, event: CompositionEvent) {
      // Dictation can legitimately omit compositionstart. Only a reset can leave an old candidate.
      if (guard && !confirmed) {
        if (!candidate) {
          // Keep pending edits, but ignore the keyboard moving just the selection to an old marked range.
          const before = view.state
          flush = 'capture'
          try {
            flushDomObserver(view)
          } finally {
            flush = undefined
          }
          const state = view.state.doc === before.doc ? before : view.state
          candidate = { state, length: 0, inputPending: true }
          if (performance.now() - resetAt > LATE_COMMIT_WINDOW_MS) {
            guard = 'edited'
          }
        }
        candidate.length = event.data.length
        candidate.inputPending = true
      }
      text = event.data
    },
    end() {
      if (!candidate) {
        inserted = undefined
      }
      confirmed = false
      text = ''
    },
    reset(view: EditorView) {
      // ProseMirror can finish the editor transaction before the keyboard sends compositionend.
      if (!view.composing && !text && !candidate) {
        return
      }
      restore(view)
      inserted = undefined
      resetAt = performance.now()
      confirmed = false
      guard = 'reset'
      text = ''
      flush = 'reset'
      try {
        resetPromptComposition(view)
      } finally {
        flush = undefined
      }
    },
    beforeInput(view: EditorView, event: InputEvent) {
      if (!candidate) {
        return
      }
      if (
        event.isComposing ||
        event.inputType.includes('Composition') ||
        event.inputType === 'insertReplacementText' ||
        (event.inputType === 'insertText' &&
          candidate.inputPending &&
          event.data &&
          text.endsWith(event.data))
      ) {
        candidate.inputPending = false
        return
      }
      if (event.inputType === 'deleteContentBackward') {
        flushDomObserver(view)
        if (candidate && !candidate.state.doc.eq(view.state.doc)) {
          // A native deletion must consume the candidate before we restore the draft.
          if (!event.cancelable) {
            return
          }
          event.preventDefault()
        }
      }
      restore(view)
    },
    accept(tr: Transaction) {
      if (flush === 'reset' || (flush === 'capture' && !tr.docChanged)) {
        return false
      }
      if (candidate && tr.docChanged) {
        candidate.inputPending = false
        // A startless update can revise its own insertion, never text from before the reset.
        if (guard === 'edited' && tr.before === candidate.state.doc && tr.steps.length === 1) {
          const range = inserted
          const { from, to } = range ?? candidate.state.selection
          const { length } = candidate
          tr.mapping.maps[0]?.forEach((start, end, newStart, newEnd) => {
            const safe = range
              ? start >= from && end <= to
              : from === to && start === from && end === to && newEnd - newStart >= length
            if (safe) {
              candidate = undefined
              inserted = text ? { from, to: to + newEnd - end } : undefined
            }
          })
        }
        return !candidate
      }
      if (candidate) {
        return false
      }
      if (guard && tr.docChanged) {
        inserted = undefined
        guard =
          tr.doc.content.size > tr.before.content.size &&
          !tr.getMeta('uiEvent') &&
          !isHistoryTransaction(tr)
            ? 'edited'
            : 'reset'
      }
      return true
    }
  }
}
