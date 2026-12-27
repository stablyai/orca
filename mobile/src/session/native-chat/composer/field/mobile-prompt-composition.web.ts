import { isHistoryTransaction } from '@tiptap/pm/history'
import type { EditorState, Transaction } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import { fieldKey } from './mobile-bot-prompt-document.web'

const agent = globalThis.navigator?.userAgent ?? ''
const WEBKIT = /AppleWebKit/.test(agent) && !/Chrome|Chromium|Android/.test(agent)

export function flushDomObserver(
  view: EditorView,
  method: 'forceFlush' | 'flushSoon' = 'forceFlush'
): void {
  const obs: unknown = Reflect.get(view, 'domObserver')
  const fn: unknown = obs && typeof obs === 'object' ? Reflect.get(obs, method) : null
  if (typeof fn === 'function') {
    Reflect.apply(fn, obs, method === 'forceFlush' ? [true] : [])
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
  let enterKey = false
  let paragraph: number | undefined
  let inserted: { from: number; to: number } | undefined
  let guard: 'reset' | 'edited' | undefined
  let candidate: { state: EditorState; length: number; inputPending: boolean } | undefined

  function finishParagraph(view?: EditorView): void {
    if (paragraph !== undefined) {
      window.clearTimeout(paragraph)
      paragraph = undefined
      if (view) {
        flushDomObserver(view)
      }
    }
  }

  function restore(view: EditorView): void {
    if (!candidate) {
      return
    }
    flushDomObserver(view)
    if (candidate) {
      const { state } = candidate
      const field = fieldKey.getState(view.state)
      view.updateState(
        field === fieldKey.getState(state) ? state : state.apply(state.tr.setMeta(fieldKey, field))
      )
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
      return !!candidate || paragraph !== undefined
    },
    destroy: () => finishParagraph(),
    keyDown(event: KeyboardEvent) {
      enterKey = event.keyCode === 13
    },
    restore,
    start(view: EditorView) {
      restore(view)
      inserted = undefined
      if (guard) {
        guard = 'edited'
      }
      confirmed = true
      text = ''
    },
    update(view: EditorView, event: CompositionEvent) {
      if (flush === 'reset') {
        return
      }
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
    reset(view: EditorView, source: 'draft' | 'paste') {
      // ProseMirror can finish the editor transaction before the keyboard sends compositionend.
      const interrupted = view.composing || text || candidate
      if (!interrupted && paragraph === undefined) {
        return
      }
      // A host rewrite already has the next draft's callbacks. Only a paste can publish a buffered edit.
      flush = source === 'draft' ? 'reset' : undefined
      try {
        finishParagraph(view)
        if (!interrupted) {
          return
        }
        restore(view)
        inserted = undefined
        resetAt = performance.now()
        confirmed = false
        guard = 'reset'
        text = ''
        flush = 'reset'
        resetPromptComposition(view)
      } finally {
        flush = undefined
      }
    },
    beforeInput(view: EditorView, event: InputEvent) {
      if (WEBKIT && (event.inputType === 'insertParagraph' || event.inputType === 'insertText')) {
        const typedEnter = enterKey
        enterKey = false
        if (paragraph !== undefined) {
          return
        }
        // WebKit can split one IME commit. Redrawing its first paragraph detaches the next insertion.
        const split =
          event.inputType === 'insertParagraph'
            ? !typedEnter || text.includes('\n')
            : candidate &&
              event.data &&
              text[event.data.length] === '\n' &&
              text.startsWith(event.data)
        if (split) {
          if (candidate && !text.includes('\n')) {
            restore(view)
          }
          flushDomObserver(view, 'flushSoon')
          paragraph = window.setTimeout(() => finishParagraph(view), 0)
          return
        }
      }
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
        const cleared = tr.doc.childCount === 1 && tr.doc.firstChild?.content.size === 0
        guard = cleared || tr.getMeta('uiEvent') || isHistoryTransaction(tr) ? 'reset' : 'edited'
      }
      return true
    }
  }
}
