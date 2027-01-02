import { translate } from '../../../i18n/mobile-i18n'
import { lostWriteText } from '../../../query/offline-refusal'
import { hostCopyCodedText } from '../../../session/native-chat/host-copy-text'
import { GIT_WRITE_RPC_RESPONSE_TIMEOUT_MS } from '#shared/git/commands/git-write-rpc-timeout'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import { requireGitStageWorktreeScopeReceipt } from '#shared/git/paths/git-stage-worktree-scope'
import {
  hostReplyErrorTextOrFallback,
  refusedRpcMessageOrFallback
} from '../../../transport/rpc/rpc-refusal-message'
import type { RpcResponse } from '../../../transport/rpc/rpc-wire-types'
import {
  gitBulkStageRun,
  gitCommitRun,
  gitFastForwardRun,
  gitPushRun
} from '../../git/mobile-git-mutation-operations'
import { sendMobileGitCommit } from '../../git/send-mobile-git-commit'
import { UnconfirmedCommitError } from '../../commits/unconfirmed-commit'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { gitStatusProjectionRead } from '../../git/mobile-git-read-operations'
import type { MobileGitStatusHostPayload as MobileGitStatusResult } from '../../git/git-status-reply-schema'
import type { UnvalidatedRpcRequestPort } from '../../../transport/rpc/unvalidated-rpc-request-port'

type MobileHostedReviewStatusReadResult =
  | { ok: true; status: MobileGitStatusResult | null }
  | { ok: false; error: string }

type MobileHostedReviewMutationResult = { ok: true } | { ok: false; error: string }

export async function readMobileHostedReviewGitStatus(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  wakeWslDistro = false
): Promise<MobileHostedReviewStatusReadResult> {
  const reply = await gitStatusProjectionRead.request(client, {
    worktree: `id:${worktreeId}`,
    ...(wakeWslDistro && { wakeWslDistro: true })
  })
  try {
    return { ok: true, status: gitStatusProjectionRead.interpret(reply) }
  } catch (error) {
    return {
      ok: false,
      error: refusedRpcMessageOrFallback(
        error,
        translate(
          'sourceControl.hostedReviewGitPreparation.refreshFailed',
          'Unable to refresh source control'
        )
      )
    }
  }
}

export function mobileHostedReviewBranchStillMatches(
  inputBranch: string,
  status: MobileGitStatusResult | null
): boolean {
  const branch = status?.branch
  return Boolean(branch && (branch === inputBranch || branch === `refs/heads/${inputBranch}`))
}

// Refusal without a message uses step copy; other transport errors keep their own message.
async function settleMobileHostedReviewMutation(
  send: () => Promise<RpcResponse>,
  interpret: (reply: RpcResponse) => unknown,
  fallback: string
): Promise<MobileHostedReviewMutationResult> {
  let reply: RpcResponse
  try {
    reply = await send()
  } catch (error) {
    return {
      ok: false,
      error: lostWriteText(error) ?? (error instanceof Error ? error.message : fallback)
    }
  }
  try {
    interpret(reply)
  } catch (error) {
    return { ok: false, error: refusedRpcMessageOrFallback(error, fallback) }
  }
  return { ok: true }
}

export function pushMobileHostedReviewBranch(
  client: UnvalidatedRpcRequestPort,
  params: RpcSendParams<'git.push'>,
  fallback: string
): Promise<MobileHostedReviewMutationResult> {
  return settleMobileHostedReviewMutation(
    () =>
      gitPushRun.request(client, params, { responseTimeoutMs: GIT_WRITE_RPC_RESPONSE_TIMEOUT_MS }),
    (reply) => gitPushRun.interpret(reply),
    fallback
  )
}

export function fastForwardMobileHostedReviewBranch(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string
): Promise<MobileHostedReviewMutationResult> {
  return settleMobileHostedReviewMutation(
    () =>
      gitFastForwardRun.request(
        client,
        { worktree: `id:${worktreeId}` },
        { responseTimeoutMs: GIT_WRITE_RPC_RESPONSE_TIMEOUT_MS }
      ),
    (reply) => gitFastForwardRun.interpret(reply),
    translate(
      'sourceControl.hostedReviewGitPreparation.updateBranchFailed',
      'Could not update the remote branch. Retry Create PR.'
    )
  )
}

export function stageMobileHostedReviewPaths(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  filePaths: string[]
): Promise<MobileHostedReviewMutationResult> {
  return settleMobileHostedReviewMutation(
    () =>
      gitBulkStageRun.request(
        client,
        { worktree: `id:${worktreeId}`, filePaths },
        { responseTimeoutMs: GIT_WRITE_RPC_RESPONSE_TIMEOUT_MS }
      ),
    (reply) => gitBulkStageRun.interpret(reply),
    translate('sourceControl.hostedReviewGitPreparation.stageFailed', 'Failed to stage changes')
  )
}

export function stageAllMobileHostedReviewChanges(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string
): Promise<MobileHostedReviewMutationResult> {
  const stageFailed = translate(
    'sourceControl.hostedReviewGitPreparation.stageFailed',
    'Failed to stage changes'
  )
  return settleMobileHostedReviewMutation(
    // No paths: older hosts strip scope, so they stage nothing and fail the receipt check.
    () =>
      gitBulkStageRun.request(
        client,
        { worktree: `id:${worktreeId}`, filePaths: [], scope: 'all' },
        { responseTimeoutMs: GIT_WRITE_RPC_RESPONSE_TIMEOUT_MS }
      ),
    (reply) => {
      const result = gitBulkStageRun.interpret(reply)
      try {
        requireGitStageWorktreeScopeReceipt(result, 'all')
      } catch {
        // The receipt error is untranslated English.
        throw new Error(stageFailed)
      }
    },
    stageFailed
  )
}

// The Create PR sheet can't be closed while it commits.
const CREATE_SHEET_RECONNECT_WAIT_MS = 60_000

export async function commitMobileHostedReviewStagedChanges(
  client: RpcClient,
  worktreeId: string,
  message: string
): Promise<{ ok: true } | { ok: false; error: string; unconfirmed?: true }> {
  let reply: RpcResponse
  try {
    ;({ reply } = await sendMobileGitCommit(client, worktreeId, message, {
      reconnectWaitMs: CREATE_SHEET_RECONNECT_WAIT_MS
    }))
  } catch (error) {
    return {
      ok: false,
      ...(error instanceof UnconfirmedCommitError ? { unconfirmed: true } : {}),
      error:
        error instanceof Error
          ? error.message
          : translate('sourceControl.hostedReviewGitPreparation.commitFailed', 'Commit failed')
    }
  }
  let outcome: ReturnType<typeof gitCommitRun.interpret>
  try {
    outcome = gitCommitRun.interpret(reply)
  } catch (error) {
    return {
      ok: false,
      error: refusedRpcMessageOrFallback(
        error,
        translate('sourceControl.hostedReviewGitPreparation.commitFailed', 'Commit failed')
      )
    }
  }
  // Acceptance can still carry an in-band commit failure.
  return outcome.success === true
    ? { ok: true }
    : {
        ok: false,
        error: hostCopyCodedText(
          outcome.errorCode,
          hostReplyErrorTextOrFallback(
            outcome.error,
            translate('sourceControl.hostedReviewGitPreparation.commitFailed', 'Commit failed')
          )
        )
      }
}
