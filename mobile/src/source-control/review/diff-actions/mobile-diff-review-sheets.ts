import type { MobileDiffReviewQueueItem } from '../diff-state/mobile-diff-review-queue'
import type { LineRange } from '../diff-screen/MobileDiffReviewLines'
import type { MobileDiffLine } from '../diff-state/mobile-diff-lines'
import { placeMobileDiffRange } from '../diff-state/mobile-diff-line-placement'
import type {
  ComposerState,
  ReviewDiffState,
  SendSheetState
} from '../diff-state/mobile-diff-review-screen-model'

export type ReviewSheet =
  /** `only` limits the sheet to these notes, e.g. the one just written. */
  | { kind: 'send'; load: SendSheetState; only?: readonly string[] }
  | { kind: 'discard'; target: MobileDiffReviewQueueItem }
  | { kind: 'composer'; composer: ComposerState }
  | { kind: 'completion' }
  | { kind: 'files' }
  | ReviewRangeSheet

/** Lines picked in the diff, inclusive, in the file `itemKey` names, waiting for a note to send or post. */
export type ReviewRangeSheet = LineRange & {
  kind: 'range'
  itemKey: string
  /** The diff they were picked in; a reload can move them. */
  diffLines: readonly MobileDiffLine[]
}

export type ReviewSheetKind = ReviewSheet['kind']

export type ReviewSheetsState = {
  requested: ReviewSheet | null
  /** A background sheet waiting for `requested` to close; never of the same kind. */
  deferred: ReviewSheet | null
}

export type ReviewSheetsAction =
  | { type: 'open'; sheet: ReviewSheet }
  | { type: 'openWhenIdle'; sheet: ReviewSheet }
  /** With `sheet`, closes only that very presentation, so a slow completion can't close a newer one. */
  | { type: 'close'; kind: ReviewSheetKind; sheet?: ReviewSheet }
  | { type: 'updateSend'; load: SendSheetState }

export const NO_REVIEW_SHEETS: ReviewSheetsState = { requested: null, deferred: null }

export function reduceReviewSheets(
  state: ReviewSheetsState,
  action: ReviewSheetsAction
): ReviewSheetsState {
  const { requested, deferred } = state
  switch (action.type) {
    case 'open':
      // Why: the newest request wins; a background sheet only survives a refresh of the same sheet.
      return {
        requested: action.sheet,
        deferred: requested?.kind === action.sheet.kind ? deferred : null
      }
    case 'openWhenIdle':
      if (!requested) {
        return { requested: action.sheet, deferred: null }
      }
      // Why: a background opener waits behind the user's sheet and never displaces it.
      if (deferred || requested.kind === action.sheet.kind) {
        return state
      }
      return { requested, deferred: action.sheet }
    case 'close':
      if (action.sheet && requested !== action.sheet && deferred !== action.sheet) {
        return state
      }
      if (requested?.kind === action.kind) {
        return { requested: deferred, deferred: null }
      }
      if (deferred?.kind === action.kind) {
        return { requested, deferred: null }
      }
      return state
    case 'updateSend':
      // Why: a list that resolves after Send Notes was dismissed must not bring it back.
      if (requested?.kind !== 'send') {
        return state
      }
      return { requested: { ...requested, load: action.load }, deferred }
  }
}

export function reviewSheetIntents(dispatch: (action: ReviewSheetsAction) => void) {
  return {
    openSheet: (sheet: ReviewSheet) => dispatch({ type: 'open', sheet }),
    /** For async openers: waits for the user's sheet to close instead of closing it. */
    openSheetWhenIdle: (sheet: ReviewSheet) => dispatch({ type: 'openWhenIdle', sheet }),
    closeSheet: (kind: ReviewSheetKind, sheet?: ReviewSheet) =>
      dispatch({ type: 'close', kind, ...(sheet ? { sheet } : {}) }),
    updateSendSheet: (load: SendSheetState) => dispatch({ type: 'updateSend', load })
  }
}

export type ReviewSheetIntents = ReturnType<typeof reviewSheetIntents>

/** The sheet's lines in the diff shown now, as picked while none is loaded; null: pick them again. */
export function placeReviewRange(
  sheet: ReviewRangeSheet,
  diffState: ReviewDiffState
): LineRange | null {
  if (
    diffState.kind === 'idle' ||
    diffState.kind === 'loading' ||
    diffState.kind === 'error' ||
    diffState.itemKey !== sheet.itemKey
  ) {
    return sheet
  }
  return diffState.kind === 'ready'
    ? placeMobileDiffRange(sheet, sheet.diffLines, diffState.lines)
    : null
}

export function reviewSheetKey(sheet: ReviewSheet): ReviewSheetKind {
  return sheet.kind
}
