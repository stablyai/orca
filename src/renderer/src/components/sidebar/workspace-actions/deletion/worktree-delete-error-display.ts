import type { WorktreeForceDeleteReason } from '../../../../../../shared/worktree/removal/removal'
import { isSubmoduleWorktreeRemovalRefusal } from '../../../../../../shared/worktree/removal/removal'
import { leadsWithArchiveHookRefusal } from '../../../../../../shared/worktree/removal/archive-hook-removal-gate'
import { echoesOwnRefusal } from '../../../../../../shared/worktree/removal/session-teardown-refusal'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { getSubmoduleRemovalRefusalCopy } from './delete-worktree-toast'
import type { Translate } from '../../../../i18n/use-translate'

/** A decided refusal's text is shown raw: markers inside it never pick other copy. */
export type WorktreeDeleteDisplayVerdict = { sessionRefusal?: boolean; archiveRefusal?: boolean }

type DisplayedDeleteState = {
  isDeleting: boolean
  error: string | null
  attemptId?: number
  sessionRefusal?: boolean
  canWaiveArchiveHook?: boolean
}

export function describeWorktreeDeleteError(
  error: string,
  t?: Translate,
  verdict: WorktreeDeleteDisplayVerdict = {}
): string {
  if (verdict.sessionRefusal === true || verdict.archiveRefusal === true) {
    return error
  }
  return isSubmoduleWorktreeRemovalRefusal(error) ? getSubmoduleRemovalRefusalCopy(t) : error
}

/** Own stored failures keep their attempt's verdict; listed or tokenless text gets a display-only archive check. */
export function displayRefusalVerdict(
  state: DisplayedDeleteState | undefined,
  listedError: string | null
): WorktreeDeleteDisplayVerdict {
  if (listedError === null && state?.attemptId !== undefined) {
    return {
      sessionRefusal: state.sessionRefusal === true,
      archiveRefusal: state.canWaiveArchiveHook === true
    }
  }
  const text = listedError ?? state?.error ?? null
  return {
    sessionRefusal: false,
    archiveRefusal: text !== null && leadsWithArchiveHookRefusal(text)
  }
}

/** Prefer the host-listed raw delete error so stale renderer state cannot hide it in any view. */
export function getRawWorktreeDeleteError(
  row: Pick<Worktree, 'removalError'> | null | undefined,
  state: { isDeleting: boolean; error: string | null } | undefined
): string | null {
  return row?.removalError && !state?.isDeleting ? row.removalError : (state?.error ?? null)
}

type ShownDeleteError = { text: string; listedError: string | null }

// This renderer's own validated refusal outranks the host's echo of it; a different listing wins.
function selectShownDeleteError(
  row: Pick<Worktree, 'removalError'> | null | undefined,
  state: DisplayedDeleteState | undefined
): ShownDeleteError | null {
  if (
    state?.sessionRefusal === true &&
    !state.isDeleting &&
    state.error !== null &&
    (!row?.removalError || echoesOwnRefusal(state.error, row.removalError))
  ) {
    return { text: state.error, listedError: null }
  }
  const text = getRawWorktreeDeleteError(row, state)
  if (text === null) {
    return null
  }
  const listedError = row?.removalError && !state?.isDeleting ? row.removalError : null
  return { text, listedError }
}

/** Prefer the host-listed delete error so stale renderer state cannot hide it in any view. */
export function getWorktreeDeleteErrorToShow(
  row: Pick<Worktree, 'removalError'> | null | undefined,
  state: DisplayedDeleteState | undefined,
  t?: Translate
): string | null {
  const shown = selectShownDeleteError(row, state)
  return shown === null
    ? null
    : describeWorktreeDeleteError(shown.text, t, displayRefusalVerdict(state, shown.listedError))
}

export function resolveWorktreeDeleteDialogError(args: {
  isMainWorktree: boolean
  isBatchDelete: boolean
  detachError: string | null
  worktree: Pick<Worktree, 'removalError'> | null | undefined
  deleteState:
    | (DisplayedDeleteState & {
        canForceDelete: boolean
        forceDeleteReason: WorktreeForceDeleteReason | null
      })
    | undefined
  t: Translate
}): {
  message: string
  rawMessage: string
  canForceDelete: boolean
  forceDeleteReason: WorktreeForceDeleteReason | null
  sessionRefusal: boolean
  archiveRefusal: boolean
} | null {
  if (args.isMainWorktree) {
    return null
  }
  if (args.detachError) {
    return {
      message: args.detachError,
      rawMessage: args.detachError,
      canForceDelete: false,
      forceDeleteReason: null,
      sessionRefusal: false,
      archiveRefusal: false
    }
  }
  if (args.isBatchDelete) {
    return null
  }
  const shown = selectShownDeleteError(args.worktree, args.deleteState)
  if (shown === null) {
    return null
  }
  // Listing-only errors never gain an action; the display verdict only keeps their text raw.
  const showingHostListedError = shown.listedError !== null
  const verdict = displayRefusalVerdict(args.deleteState, shown.listedError)
  return {
    message: describeWorktreeDeleteError(shown.text, args.t, verdict),
    rawMessage: shown.text,
    canForceDelete: showingHostListedError ? false : (args.deleteState?.canForceDelete ?? false),
    forceDeleteReason: showingHostListedError
      ? null
      : (args.deleteState?.forceDeleteReason ?? null),
    sessionRefusal: verdict.sessionRefusal === true,
    archiveRefusal: verdict.archiveRefusal === true
  }
}
