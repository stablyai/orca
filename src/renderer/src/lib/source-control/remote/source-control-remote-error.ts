import { translate } from '@/i18n/i18n'
import { unwrapIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { stripAnsiEscapeSequences } from '../../../../../shared/terminal/protocol/escape/ansi-escape-sequences'
import { extractPublishFailureDetail, truncateDetail } from './source-control-remote-error-detail'
import {
  GIT_AUTHENTICATION_FAILED_MESSAGE,
  GIT_DIVERGENT_PULL_POLICY_MESSAGE,
  GIT_NETWORK_ERROR_MESSAGE,
  GIT_NO_UPSTREAM_MESSAGE,
  GIT_PULL_POLICY_FAST_FORWARD_COMMAND,
  GIT_PULL_POLICY_MERGE_COMMAND,
  GIT_PULL_POLICY_REBASE_COMMAND,
  PUSH_TRACKING_FAILURE_PREFIX,
  formatSubmodulePushFailureDetail,
  stripCredentialsFromMessage
} from '../../../../../shared/git/remotes/git-remote-error'
import {
  isPushHookFailure,
  summarizePushFailure
} from '../../../../../shared/source-control/recovery/source-control-push-failure'
import {
  type PullLikeOperation,
  type PushLikeOperation,
  type RemoteOperation,
  localChangesBlockedMessage,
  mergeConflictsMessage,
  operationFailedWithDetail,
  pushHookBlockedMessage,
  remoteAccessFailedMessage,
  translateSubmodulePushFailureDetail,
  untrackedFilesBlockedMessage
} from './source-control-remote-error-copy'

const SYNC_PUSH_STAGE_ERROR = Symbol('source-control-sync-push-stage-error')
type SyncPushStageMarkedError = Error & { [SYNC_PUSH_STAGE_ERROR]?: true }

export function isNonFastForwardRemoteError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false
  }
  const message = stripAnsiEscapeSequences(error.message)
  return (
    /non-fast-forward|fetch first|updates were rejected|stale info/i.test(message) ||
    formatSubmodulePushFailureDetail(error.message)?.includes('has remote changes') === true
  )
}

export type RemoteOperationErrorOptions = {
  publish?: boolean
  isPush?: boolean
  isForcePush?: boolean
  isSync?: boolean
  isSyncPushStage?: boolean
  isFetch?: boolean
  isFastForward?: boolean
  isRebase?: boolean
  isPull?: boolean
}

export class SyncRequiresReviewError extends Error {
  // Whitespace-twin stops pass the next step; exact-copy stops keep the generic copy.
  constructor(message?: string) {
    super(
      message ??
        translate(
          'sourceControl.remoteError.syncRequiresReview',
          'Sync stopped. Review the diverged branches before pushing.'
        )
    )
  }
}

export function markSyncPushStageError<T>(error: T): T {
  if (error instanceof Error) {
    Object.defineProperty(error, SYNC_PUSH_STAGE_ERROR, {
      configurable: true,
      value: true
    })
  }
  return error
}

export function isSyncPushStageError(error: unknown): boolean {
  return (
    error instanceof Error && (error as SyncPushStageMarkedError)[SYNC_PUSH_STAGE_ERROR] === true
  )
}

function translateMainRemoteErrorSentence(message: string): string | null {
  if (message.includes(GIT_NETWORK_ERROR_MESSAGE)) {
    return translate(
      'sourceControl.remoteError.networkError',
      'Network error. Check your connection.'
    )
  }
  if (message.includes(GIT_NO_UPSTREAM_MESSAGE)) {
    return translate(
      'sourceControl.remoteError.noUpstream',
      'Branch has no upstream. Publish the branch first.'
    )
  }
  if (message.includes(GIT_DIVERGENT_PULL_POLICY_MESSAGE)) {
    return translate(
      'sourceControl.remoteError.divergentPullPolicy',
      'Pull needs a Git pull policy for divergent branches. Configure one for this repository or host, then try again: {{mergeCommand}} (merge), {{rebaseCommand}} (rebase), or {{fastForwardCommand}} (fast-forward only).',
      {
        mergeCommand: GIT_PULL_POLICY_MERGE_COMMAND,
        rebaseCommand: GIT_PULL_POLICY_REBASE_COMMAND,
        fastForwardCommand: GIT_PULL_POLICY_FAST_FORWARD_COMMAND
      }
    )
  }
  return null
}

function unconcludedMergeMessage(operation: PullLikeOperation): string {
  if (operation === 'rebase') {
    return translate(
      'sourceControl.remoteError.unconcludedMerge.rebase',
      'Rebase blocked — resolve existing conflicts first.'
    )
  }
  return operation === 'sync'
    ? translate(
        'sourceControl.remoteError.unconcludedMerge.sync',
        'Sync blocked — resolve existing merge conflicts first.'
      )
    : translate(
        'sourceControl.remoteError.unconcludedMerge.pull',
        'Pull blocked — resolve existing merge conflicts first.'
      )
}

// Share merge-error patterns so unconcluded/fresh-conflict wording stays consistent.
export const UNCONCLUDED_MERGE_ERROR_PATTERN =
  /unmerged files|needs merge|you have not concluded your merge/i
export const FRESH_MERGE_CONFLICT_ERROR_PATTERN =
  /automatic merge failed|CONFLICT \(|fix conflicts/i
export const FORCE_PUSH_REJECTED_PATTERN =
  /non-fast-forward|fetch first|updates were rejected|stale info/i
export const PUSH_REJECTED_PATTERN = /non-fast-forward|fetch first|updates were rejected/i
export const LOCAL_CHANGES_BLOCKED_PATTERN =
  /local changes.*would be overwritten|Please commit your changes or stash them|cannot (?:pull with )?rebase: (?:You have unstaged changes|Your index contains uncommitted changes)|Pull would overwrite local changes/i
export const UNTRACKED_FILES_BLOCKED_PATTERN =
  /Pull would overwrite untracked files|untracked working tree files would be overwritten/i
export const FORCE_PUSH_DESTINATION_UNVERIFIED_MESSAGE =
  'Could not verify the push destination. Set the branch upstream or choose an explicit destination, then refresh and review.'
export const FORCE_PUSH_DESTINATION_CHANGED_MESSAGE =
  'The push destination changed. Refresh and review the remote branch.'

export const unwrapRemoteOperationRawError = (error: unknown): string | null =>
  error instanceof Error
    ? stripCredentialsFromMessage(
        stripAnsiEscapeSequences(unwrapIpcErrorMessage(error.message) ?? error.message)
      )
    : null

type OperationPrecedence<T extends RemoteOperation> = readonly (readonly [
  keyof RemoteOperationErrorOptions,
  T
])[]

// Callers can set several flags; the first one set names the operation.
const PUSH_LIKE_OPERATION_PRECEDENCE = [
  ['publish', 'publish'],
  ['isSync', 'sync'],
  ['isForcePush', 'forcePush'],
  ['isPush', 'push']
] as const satisfies OperationPrecedence<PushLikeOperation>

const OPERATION_PRECEDENCE = [
  ...PUSH_LIKE_OPERATION_PRECEDENCE,
  ['isFetch', 'fetch'],
  ['isFastForward', 'fastForward'],
  ['isRebase', 'rebase'],
  ['isPull', 'pull']
] as const satisfies OperationPrecedence<RemoteOperation>

const PULL_LIKE_OPERATION_PRECEDENCE = [
  ['isRebase', 'rebase'],
  ['isSync', 'sync'],
  ['isFastForward', 'fastForward']
] as const satisfies OperationPrecedence<PullLikeOperation>

// A push hook can block a sync only once it reaches its push stage.
const PUSH_STAGE_OPERATION_PRECEDENCE = [
  ['publish', 'publish'],
  ['isSyncPushStage', 'sync'],
  ['isForcePush', 'forcePush'],
  ['isPush', 'push']
] as const satisfies OperationPrecedence<PushLikeOperation>

function requestedOperation<T extends RemoteOperation>(
  options: RemoteOperationErrorOptions | undefined,
  precedence: OperationPrecedence<T>
): T | undefined {
  return precedence.find(([flag]) => options?.[flag])?.[1]
}

function isPushLikeOperation(
  operation: RemoteOperation | undefined
): operation is PushLikeOperation {
  return PUSH_LIKE_OPERATION_PRECEDENCE.some(([, pushLike]) => pushLike === operation)
}

export function resolveRemoteOperationErrorMessage(
  error: unknown,
  options?: RemoteOperationErrorOptions
): string {
  if (error instanceof SyncRequiresReviewError) {
    return error.message
  }
  const message = unwrapRemoteOperationRawError(error)
  if (message === null) {
    return translate('sourceControl.remoteError.operationFailed', 'Remote operation failed')
  }

  if (message.startsWith(PUSH_TRACKING_FAILURE_PREFIX)) {
    return translate(
      'sourceControl.remoteError.trackingIncomplete',
      'Push succeeded. Check this branch’s upstream settings before pushing again.'
    )
  }

  const pullLikeOperation = requestedOperation(options, PULL_LIKE_OPERATION_PRECEDENCE) ?? 'pull'

  if (UNCONCLUDED_MERGE_ERROR_PATTERN.test(message)) {
    return unconcludedMergeMessage(pullLikeOperation)
  }

  if (FRESH_MERGE_CONFLICT_ERROR_PATTERN.test(message)) {
    return mergeConflictsMessage(pullLikeOperation)
  }

  const operation = requestedOperation(options, OPERATION_PRECEDENCE)
  if (isPushLikeOperation(operation)) {
    const detail = translateSubmodulePushFailureDetail(message)
    if (detail) {
      return operationFailedWithDetail(operation, truncateDetail(detail))
    }
  }

  if (options?.isForcePush) {
    switch (message) {
      case FORCE_PUSH_DESTINATION_UNVERIFIED_MESSAGE:
        return translate(
          'sourceControl.remoteError.forcePushDestinationUnverified',
          'Set an upstream branch or choose an explicit push destination, then refresh and review the remote branch.'
        )
      case FORCE_PUSH_DESTINATION_CHANGED_MESSAGE:
        return translate(
          'sourceControl.remoteError.forcePushDestinationChanged',
          'The push destination changed. Refresh and review the remote branch.'
        )
    }
  }

  const pushStageOperation = requestedOperation(options, PUSH_STAGE_OPERATION_PRECEDENCE)
  if (pushStageOperation && isPushHookFailure(message)) {
    return pushHookBlockedMessage(pushStageOperation, summarizePushFailure(message))
  }

  // Sync already pulled; NFF means the remote raced before its inner push. Choose sync wording before the shared push path, never misleading Pull first advice.
  if (options?.isSync && PUSH_REJECTED_PATTERN.test(message)) {
    return translate(
      'sourceControl.remoteError.syncRemoteMoved',
      'Sync failed — remote moved while syncing. Try again.'
    )
  }

  // Lease rejection means remote changed since our snapshot; Pull first could reintroduce commits the explicit force-push meant to replace.
  if (options?.isForcePush && FORCE_PUSH_REJECTED_PATTERN.test(message)) {
    return translate(
      'sourceControl.remoteError.forcePushRejected',
      'Force push rejected — remote changed since last fetch. Fetch first, then try again.'
    )
  }

  // Share rejected/NFF handling across publish and push for consistent actions.
  if (PUSH_REJECTED_PATTERN.test(message)) {
    return translate(
      'sourceControl.remoteError.pushRejected',
      'Push rejected — remote has changes. Pull first, then try again.'
    )
  }

  // Collapse overwritten-worktree refusal to one line instead of listing every affected path in the toast.
  // Rebase (and pull with rebase) refuses any dirty tree with Git's require_clean_work_tree() line.
  if (LOCAL_CHANGES_BLOCKED_PATTERN.test(message)) {
    return localChangesBlockedMessage(pullLikeOperation)
  }

  if (/Pull would overwrite untracked files/i.test(message)) {
    return untrackedFilesBlockedMessage(pullLikeOperation)
  }

  // Why: the normalized auth message has no `fatal:` line and usually arrives IPC/RPC-wrapped.
  if (message.includes(GIT_AUTHENTICATION_FAILED_MESSAGE)) {
    return operationFailedWithDetail(
      operation ?? 'pull',
      translate(
        'sourceControl.remoteError.authenticationFailed',
        'Authentication failed. Check your remote credentials.'
      )
    )
  }

  // Prefer git fatal/remote detail over generic connection messages for auth/protected-branch failures.
  if (isPushLikeOperation(operation)) {
    return remoteAccessFailedMessage(operation, extractPublishFailureDetail(message))
  }

  // Why: main's own sentences, matched whole like the auth message; the detail is not truncated so the git config commands stay intact.
  const mainSentenceDetail = translateMainRemoteErrorSentence(message)
  if (mainSentenceDetail) {
    return operationFailedWithDetail(operation ?? 'pull', mainSentenceDetail)
  }

  if (operation) {
    const detail = extractPublishFailureDetail(message) ?? truncateDetail(message)
    return operationFailedWithDetail(operation, detail)
  }

  return message
}
