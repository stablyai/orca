import type { TerminalClipboardWriteFailureReason } from '../../../../../shared/clipboard/terminal-clipboard-write-failure'

/** failed: B; unconfirmed: B′ (Windows read-back); retryFailed: C; web: browser needs a click. */
export type Osc52ClipboardNoteKind = 'failed' | 'unconfirmed' | 'retryFailed' | 'web'

export type Osc52ClipboardNote = {
  serial: number
  kind: Osc52ClipboardNoteKind
  text: string
  intent: number
  writeSeq: number
  userInitiated: boolean
}

export type Osc52ClipboardNoteState = {
  /** Bumped only by user-initiated OSC 52 dispatches. */
  intentGeneration: number
  lastSerial: number
  displayed: Osc52ClipboardNote | null
  pendingRetry: { serial: number; intent: number; writeSeq: number } | null
}

export type Osc52ClipboardWriteTicket = { intent: number }

export const INITIAL_OSC52_CLIPBOARD_NOTE_STATE: Osc52ClipboardNoteState = {
  intentGeneration: 0,
  lastSerial: 0,
  displayed: null,
  pendingRetry: null
}

function isNoteCurrent(
  state: Osc52ClipboardNoteState,
  note: { intent: number; writeSeq: number },
  writeSeq: number
): boolean {
  return note.intent === state.intentGeneration && note.writeSeq === writeSeq
}

export function osc52WriteDispatched(
  state: Osc52ClipboardNoteState,
  userInitiated: boolean
): { state: Osc52ClipboardNoteState; ticket: Osc52ClipboardWriteTicket } {
  if (!userInitiated) {
    // A background write must not supersede anything until it actually lands.
    return { state, ticket: { intent: state.intentGeneration } }
  }
  const intentGeneration = state.intentGeneration + 1
  return { state: { ...state, intentGeneration }, ticket: { intent: intentGeneration } }
}

/** writeSeq is read after the write landed, so a note shown before it is no longer current. */
export function osc52WriteSucceeded(
  state: Osc52ClipboardNoteState,
  ticket: Osc52ClipboardWriteTicket,
  writeSeq: number
): { state: Osc52ClipboardNoteState; dismissSerial: number | null } {
  const note = state.displayed
  if (ticket.intent !== state.intentGeneration || !note || isNoteCurrent(state, note, writeSeq)) {
    return { state, dismissSerial: null }
  }
  return { state: { ...state, displayed: null }, dismissSerial: note.serial }
}

export function osc52WriteFailed(
  state: Osc52ClipboardNoteState,
  input: {
    ticket: Osc52ClipboardWriteTicket
    text: string
    reason: TerminalClipboardWriteFailureReason
    userInitiated: boolean
    isWeb: boolean
    writeSeq: number
  }
): { state: Osc52ClipboardNoteState; show: Osc52ClipboardNote | null } {
  const none = { state, show: null }
  // Unreachable from OSC 52 (payload cap is far below the write cap); nothing to retry.
  if (input.reason === 'too-large' || input.ticket.intent !== state.intentGeneration) {
    return none
  }
  if (!input.isWeb && !input.userInitiated) {
    return none
  }
  const shown = state.displayed
  if (
    !input.userInitiated &&
    shown?.userInitiated &&
    shown.kind !== 'retryFailed' &&
    isNoteCurrent(state, shown, input.writeSeq)
  ) {
    // A background refusal never replaces a recoverable copy the user made.
    return none
  }
  const note: Osc52ClipboardNote = {
    serial: state.lastSerial + 1,
    kind: input.isWeb ? 'web' : input.reason === 'unconfirmed' ? 'unconfirmed' : 'failed',
    text: input.text,
    intent: input.ticket.intent,
    writeSeq: input.writeSeq,
    userInitiated: input.userInitiated
  }
  return { state: { ...state, lastSerial: note.serial, displayed: note }, show: note }
}

/** write: run the retry; close: let the toast close itself without writing; ignore: leave the UI untouched. */
export type Osc52RetryClickDecision = 'write' | 'close' | 'ignore'

export function osc52RetryClicked(
  state: Osc52ClipboardNoteState,
  serial: number,
  writeSeq: number
): { state: Osc52ClipboardNoteState; decision: Osc52RetryClickDecision } {
  const note = state.displayed
  if (!note || note.serial !== serial || note.kind === 'retryFailed') {
    return { state, decision: 'ignore' }
  }
  if (!isNoteCurrent(state, note, writeSeq)) {
    return { state: { ...state, displayed: null }, decision: 'close' }
  }
  return {
    state: {
      ...state,
      displayed: null,
      pendingRetry: { serial, intent: note.intent, writeSeq }
    },
    decision: 'write'
  }
}

export function osc52RetrySettled(
  state: Osc52ClipboardNoteState,
  serial: number,
  outcome: { ok: boolean; writeSeq: number }
): { state: Osc52ClipboardNoteState; show: Osc52ClipboardNote | null } {
  const retry = state.pendingRetry
  if (!retry || retry.serial !== serial) {
    return { state, show: null }
  }
  const settled = { ...state, pendingRetry: null }
  if (outcome.ok || state.lastSerial !== serial || !isNoteCurrent(state, retry, outcome.writeSeq)) {
    return { state: settled, show: null }
  }
  const note: Osc52ClipboardNote = {
    serial: state.lastSerial + 1,
    kind: 'retryFailed',
    text: '',
    intent: retry.intent,
    writeSeq: outcome.writeSeq,
    userInitiated: true
  }
  return { state: { ...settled, lastSerial: note.serial, displayed: note }, show: note }
}

export function osc52NoteClosed(
  state: Osc52ClipboardNoteState,
  serial: number
): Osc52ClipboardNoteState {
  return state.displayed?.serial === serial ? { ...state, displayed: null } : state
}
