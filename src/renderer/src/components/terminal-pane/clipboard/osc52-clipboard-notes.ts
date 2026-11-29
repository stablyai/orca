import type { ClipboardWriteSequenceSnapshot } from '../../../../../shared/clipboard/clipboard-write-sequence'
import type { TerminalClipboardWriteFailureReason } from '../../../../../shared/clipboard/terminal-clipboard-write-failure'

/** failed: B; unconfirmed: B′ (Windows read-back); retryFailed: C; web: browser needs a click. */
export type Osc52ClipboardNoteKind = 'failed' | 'unconfirmed' | 'retryFailed' | 'web'

export type Osc52ClipboardNote = {
  serial: number
  kind: Osc52ClipboardNoteKind
  text: string
  /** Dispatch number of the write this note offers to redo (the retry's, once one runs). */
  seq: number
  userInitiated: boolean
  retrying: boolean
  /** Toast instance this note renders in; a new one after the previous closed, since a closing toast can't be revived. */
  presentation: number
}

/** The single toast slot every note shares; show() replaces whatever is there in place. */
export type Osc52ClipboardNoteScreen = {
  show: (note: Osc52ClipboardNote) => void
  dismiss: () => void
}

export type Osc52ClipboardWriteHandle = {
  succeeded: () => void
  failed: (reason: TerminalClipboardWriteFailureReason) => void
}

/**
 * Ordering rule, applied to failures and retries alike: a note for write N stays actionable only
 * while no write dispatched after N is pending or has landed (sequence().live <= N). Writes are
 * numbered when they start, so a newer copy wins whichever finishes first, and a newer write that
 * fails never supersedes anything.
 */
/** How long a retry may hold its note open; a later outcome is ignored. */
export const OSC52_RETRY_CEILING_MS = 30_000

export function createOsc52ClipboardNotes(deps: {
  sequence: () => ClipboardWriteSequenceSnapshot
  screen: Osc52ClipboardNoteScreen
  /** Explicit retry write; must go through the numbered bridge. */
  writeText: (text: string) => Promise<void>
  /** Schedules the retry ceiling; returns a cancel function. */
  setTimer?: (ms: number, run: () => void) => () => void
}) {
  let displayed: Osc52ClipboardNote | null = null
  let lastSerial = 0
  let presentation = 0
  let presentationClosed = false
  let cancelRetryCeiling: (() => void) | null = null
  const setTimer =
    deps.setTimer ??
    ((ms: number, run: () => void) => {
      const timer = setTimeout(run, ms)
      return () => clearTimeout(timer)
    })

  const isSuperseded = (seq: number): boolean => deps.sequence().live > seq
  const show = (note: Omit<Osc52ClipboardNote, 'serial' | 'presentation'>): void => {
    lastSerial += 1
    if (presentationClosed) {
      presentation += 1
      presentationClosed = false
    }
    displayed = { ...note, serial: lastSerial, presentation }
    deps.screen.show(displayed)
  }
  const dismiss = (): void => {
    displayed = null
    presentationClosed = true
    deps.screen.dismiss()
  }
  const endRetryCeiling = (): void => {
    cancelRetryCeiling?.()
    cancelRetryCeiling = null
  }

  function settleRetry(serial: number, ok: boolean): void {
    const note = displayed
    if (!note || note.serial !== serial || !note.retrying) {
      // A newer note took the slot, or the retry outlived its ceiling; a late outcome changes nothing.
      return
    }
    endRetryCeiling()
    if (ok || isSuperseded(note.seq)) {
      dismiss()
      return
    }
    show({ ...note, kind: 'retryFailed', retrying: false })
  }

  return {
    /** Call right after the bridge accepted the write, so `seq` is that write's number. */
    dispatched(write: {
      text: string
      userInitiated: boolean
      seq: number
      isWeb: boolean
    }): Osc52ClipboardWriteHandle {
      return {
        succeeded: () => {
          // Only this write landing retires an older note; another pending write proves nothing yet.
          if (displayed && !displayed.retrying && write.seq > displayed.seq) {
            dismiss()
          }
        },
        failed: (reason) => {
          // Unreachable from OSC 52 (payload cap is far below the write cap); nothing to retry.
          if (reason === 'too-large' || isSuperseded(write.seq)) {
            return
          }
          if (!write.isWeb && !write.userInitiated) {
            return
          }
          const current = displayed
          if (current && current.seq > write.seq) {
            // An older write rejecting late never replaces a newer note.
            return
          }
          if (
            !write.userInitiated &&
            current?.userInitiated &&
            (current.retrying || (current.kind !== 'retryFailed' && !isSuperseded(current.seq)))
          ) {
            // A background refusal never replaces a recoverable copy the user made, or its retry.
            return
          }
          show({
            kind: write.isWeb ? 'web' : reason === 'unconfirmed' ? 'unconfirmed' : 'failed',
            text: write.text,
            seq: write.seq,
            userInitiated: write.userInitiated,
            retrying: false
          })
        }
      }
    },

    /** Returns whether the toast must stay open (true) or may close itself (false). */
    retryClicked(serial: number): { keepOpen: boolean } {
      const note = displayed
      if (!note || note.serial !== serial || note.retrying || note.kind === 'retryFailed') {
        // Stale or repeated click: leave whatever is on screen untouched.
        return { keepOpen: true }
      }
      if (isSuperseded(note.seq)) {
        displayed = null
        presentationClosed = true
        return { keepOpen: false }
      }
      let write: Promise<void>
      try {
        write = deps.writeText(note.text)
      } catch {
        write = Promise.reject(new Error('retry bridge unavailable'))
      }
      // Re-stamp with the retry's own number: the same rule now guards its outcome. The user clicked,
      // so a background refusal can no longer take the slot; show() holds the toast open meanwhile.
      displayed = { ...note, seq: deps.sequence().dispatched, retrying: true, userInitiated: true }
      deps.screen.show(displayed)
      endRetryCeiling()
      cancelRetryCeiling = setTimer(OSC52_RETRY_CEILING_MS, () => {
        cancelRetryCeiling = null
        if (displayed?.serial === serial && displayed.retrying) {
          // A retry that never answers must not pin the note or its text.
          dismiss()
        }
      })
      void write.then(
        () => settleRetry(serial, true),
        () => settleRetry(serial, false)
      )
      // Keep the toast mounted so a fast failure can turn it into C in place.
      return { keepOpen: true }
    },

    /** The toast instance for `closedPresentation` closed; `serial` is the note it was created for. */
    closed(serial: number, closedPresentation: number): void {
      if (closedPresentation !== presentation) {
        return
      }
      presentationClosed = true
      if (!displayed) {
        return
      }
      if (displayed.serial !== serial) {
        // A newer note was updated into the toast that is now closing; give it a toast of its own.
        presentation += 1
        presentationClosed = false
        displayed = { ...displayed, presentation }
        deps.screen.show(displayed)
        return
      }
      // A running retry outlives its toast closing, so its failure can still show C (in a new toast).
      if (!displayed.retrying) {
        displayed = null
      }
    },

    current: (): Osc52ClipboardNote | null => displayed
  }
}
