import { localizeWorktreeRemovalWarning } from '@/runtime/errors/ipc-error'
import type { WorktreeForceDeleteReason } from '../../../../../../shared/worktree/removal/removal'
import {
  isStructuredSessionForceDeleteReason,
  isSubmoduleWorktreeRemovalRefusal,
  isUncheckedWorktreeRemovalRefusal
} from '../../../../../../shared/worktree/removal/removal'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  getSubmoduleRemovalRefusalCopy,
  getUncheckedRemovalRefusalCopy
} from './delete-worktree-toast'
import type { Translate } from '../../../../i18n/use-translate'

export function describeWorktreeDeleteError(
  error: string,
  t?: Translate,
  storedReason: WorktreeForceDeleteReason | null = null
): string {
  // A stored session reason came from proof; submodule text in its path must not replace it.
  if (isStructuredSessionForceDeleteReason(storedReason)) {
    return error
  }
  if (isUncheckedWorktreeRemovalRefusal(error)) {
    return getUncheckedRemovalRefusalCopy(t)
  }
  return isSubmoduleWorktreeRemovalRefusal(error)
    ? getSubmoduleRemovalRefusalCopy(t)
    : localizeWorktreeRemovalWarning(error, t)
}

type StoredDeleteState = {
  isDeleting: boolean
  error: string | null
  forceDeleteReason?: WorktreeForceDeleteReason | null
}

/** The stored reason describes only the store's own error, never the host-listed one shown over it. */
function storedReasonForShownError(
  row: Pick<Worktree, 'removalError'> | null | undefined,
  state: StoredDeleteState | undefined
): WorktreeForceDeleteReason | null {
  const showingHostListedError = Boolean(row?.removalError && !state?.isDeleting)
  return showingHostListedError ? null : (state?.forceDeleteReason ?? null)
}

/** Prefer the host-listed raw delete error so stale renderer state cannot hide it in any view. */
export function getRawWorktreeDeleteError(
  row: Pick<Worktree, 'removalError'> | null | undefined,
  state: { isDeleting: boolean; error: string | null } | undefined
): string | null {
  return row?.removalError && !state?.isDeleting ? row.removalError : (state?.error ?? null)
}

/** Prefer the host-listed delete error so stale renderer state cannot hide it in any view. */
export function getWorktreeDeleteErrorToShow(
  row: Pick<Worktree, 'removalError'> | null | undefined,
  state: StoredDeleteState | undefined,
  t?: Translate
): string | null {
  const error = getRawWorktreeDeleteError(row, state)
  return error === null
    ? null
    : describeWorktreeDeleteError(error, t, storedReasonForShownError(row, state))
}

export function resolveWorktreeDeleteDialogError(args: {
  isMainWorktree: boolean
  isBatchDelete: boolean
  detachError: { message: string; rawMessage: string } | null
  worktree: Pick<Worktree, 'removalError'> | null | undefined
  deleteState:
    | {
        isDeleting: boolean
        error: string | null
        canForceDelete: boolean
        forceDeleteReason: WorktreeForceDeleteReason | null
      }
    | undefined
  t: Translate
}): {
  message: string
  rawMessage: string
  canForceDelete: boolean
  forceDeleteReason: WorktreeForceDeleteReason | null
} | null {
  if (args.isMainWorktree) {
    return null
  }
  if (args.detachError) {
    return {
      ...args.detachError,
      canForceDelete: false,
      forceDeleteReason: null
    }
  }
  if (args.isBatchDelete) {
    return null
  }
  const rawMessage = getRawWorktreeDeleteError(args.worktree, args.deleteState)
  if (rawMessage === null) {
    return null
  }
  const forceDeleteReason = storedReasonForShownError(args.worktree, args.deleteState)
  return {
    message: describeWorktreeDeleteError(rawMessage, args.t, forceDeleteReason),
    rawMessage,
    canForceDelete: args.deleteState?.canForceDelete ?? false,
    forceDeleteReason
  }
}
