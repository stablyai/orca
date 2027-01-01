import { useCallback } from 'react'
import {
  GIT_WRITE_RPC_METHODS,
  GIT_WRITE_RPC_RESPONSE_TIMEOUT_MS
} from '#shared/git/commands/git-write-rpc-timeout'
import {
  type GitUpstreamDivergedProbeMode,
  shouldForcePushWithLeaseForUpstream
} from '#shared/git/remotes/git-upstream-status'
import type { GitPushTarget } from '#shared/worktree/types'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { RpcResponse, RpcSuccess } from '../../transport/rpc/rpc-wire-types'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { translate } from '../../i18n/mobile-i18n'
import { hostRpcErrorText } from '../../transport/rpc/rpc-refusal-message'
import { hostCopyCodedText } from '../../session/native-chat/host-copy-text'
import type { MobileGitReply, SendMobileGitRequest } from './mobile-git-request'
import { recoverMobileGitCommit, sendMobileGitCommit } from './send-mobile-git-commit'
import { gitUpstreamStatusSchema } from './git-status-reply-schema'
import { localizedForcePushWithLease } from '../workflows/mobile-source-control-count-copy'
import type { MobileGitStatusHostPayload, MobileGitUpstreamStatus } from './git-status-reply-schema'
import type {
  GitCommitResult,
  GitRequestError
} from '../changes/mobile-source-control-screen-state'
import { offlineRefusal } from '../../query/offline-refusal'

type Params = {
  client: RpcClient | null
  connState: ConnectionState
  worktreeId: string
  onSyncStopped: (upstream: MobileGitUpstreamStatus) => void
  onRemoteRefsMoved: () => void
}

// The branch's base can be the default branch's remote copy or the upstream, and each of these can move one.
const MOVES_REMOTE_REFS: ReadonlySet<string> = new Set([
  'git.fetch',
  'git.pull',
  'git.fastForward',
  'git.push',
  'git.rebaseFromBase'
])

function acceptGitReply<T>(response: RpcResponse, method: string): T {
  if (!response.ok) {
    const error: GitRequestError = new Error(
      (method === 'git.discard' && response.error && hostRpcErrorText(response.error, translate)) ||
        response.error?.message ||
        translate('sourceControl.useMobileGitRequests.actionFailed', 'Source control action failed')
    )
    error.code = response.error?.code
    throw error
  }
  return (response as RpcSuccess).result as T
}

export function useMobileGitRequests({
  client,
  connState,
  worktreeId,
  onSyncStopped,
  onRemoteRefsMoved
}: Params) {
  const sendGitRequest: SendMobileGitRequest = useCallback(
    async <Method extends string>(
      method: Method,
      params?: Record<string, unknown>
    ): Promise<MobileGitReply<Method>> => {
      if (!client || connState !== 'connected') {
        throw new Error(offlineRefusal())
      }
      const response = await client.sendRequest(
        method,
        {
          worktree: `id:${worktreeId}`,
          ...params
        },
        GIT_WRITE_RPC_METHODS.has(method)
          ? { responseTimeoutMs: GIT_WRITE_RPC_RESPONSE_TIMEOUT_MS }
          : undefined
      )
      if (MOVES_REMOTE_REFS.has(method)) {
        onRemoteRefsMoved()
      }
      return acceptGitReply<MobileGitReply<Method>>(response, method)
    },
    [client, connState, onRemoteRefsMoved, worktreeId]
  )

  const sendCommitRequest = useCallback(
    async (
      message: string,
      beforeSend: (clientWriteId: string) => Promise<void>
    ): Promise<{ recovered: boolean }> => {
      if (!client || connState !== 'connected') {
        throw new Error(offlineRefusal())
      }
      const { reply, recovered } = await sendMobileGitCommit(client, worktreeId, message, {
        beforeSend
      })
      const result = acceptGitReply<GitCommitResult>(reply, 'git.commit')
      if (!result || result.success !== true) {
        throw new Error(
          hostCopyCodedText(
            result?.errorCode,
            result?.error ||
              translate('sourceControl.useMobileGitRequests.commitFailed', 'Commit failed')
          )
        )
      }
      return { recovered }
    },
    [client, connState, worktreeId]
  )

  const recoverCommitRequest = useCallback(
    async (clientWriteId: string) =>
      client ? await recoverMobileGitCommit(client, clientWriteId) : false,
    [client]
  )

  const runGitSyncSteps = useCallback(
    async (pushTarget?: GitPushTarget) =>
      await runMobileGitSyncSteps(sendGitRequest, onSyncStopped, pushTarget),
    [onSyncStopped, sendGitRequest]
  )

  return { sendGitRequest, sendCommitRequest, recoverCommitRequest, runGitSyncSteps }
}

export function shownDiscardHead(status: MobileGitStatusHostPayload | null): string | undefined {
  // A failed read can keep the previous branch's rows alongside a new branch name.
  return status?.readError === undefined ? (status?.branch ?? status?.head) : undefined
}

export function discardParams(filePath: string, shownHead: string | undefined) {
  if (!shownHead) {
    throw branchStatusUnavailable()
  }
  return { filePath, shownHead }
}

function branchStatusUnavailable(): Error {
  return new Error(
    translate('sourceControl.useMobileGitRequests.branchUnavailable', 'Branch status unavailable')
  )
}

// Checked, not cast: an unreadable `ahead` would otherwise skip the push without a word.
async function readUpstreamStatusForSync(
  sendGitRequest: SendMobileGitRequest,
  divergedProbeMode: GitUpstreamDivergedProbeMode,
  pushTarget: GitPushTarget | undefined
): Promise<MobileGitUpstreamStatus> {
  const upstream = gitUpstreamStatusSchema.safeParse(
    await sendGitRequest('git.upstreamStatus', { divergedProbeMode, pushTarget })
  )
  if (!upstream.success) {
    throw branchStatusUnavailable()
  }
  return upstream.data
}

export async function runMobileGitSyncSteps(
  sendGitRequest: SendMobileGitRequest,
  onSyncStopped: (upstream: MobileGitUpstreamStatus) => void,
  pushTarget?: GitPushTarget
): Promise<void> {
  await sendGitRequest('git.fetch', { pushTarget })
  // After a rebase the remote holds old copies of these commits; a pull would merge them back.
  const upstream = await readUpstreamStatusForSync(sendGitRequest, 'exact', pushTarget)
  if (shouldForcePushWithLeaseForUpstream(upstream)) {
    onSyncStopped(upstream)
    throw new Error(localizedForcePushWithLease(undefined, upstream.upstreamName))
  }
  await sendGitRequest('git.pull', { pushTarget })
  const nextUpstream = await readUpstreamStatusForSync(sendGitRequest, 'fast', pushTarget)
  if (nextUpstream.ahead > 0) {
    await sendGitRequest('git.push', { pushTarget })
  }
}

const REJECTED_PUSH_PATTERN = /non-fast-forward|fetch first/i

export async function runMobileGitSteps(
  sendGitRequest: SendMobileGitRequest,
  steps: readonly { method: string; params?: Record<string, unknown> }[]
): Promise<void> {
  for (const { method, params } of steps) {
    try {
      await sendGitRequest(method, params)
    } catch (error) {
      if (
        method === 'git.push' &&
        // A fetch would refresh the lease and let the next force push overwrite their commits.
        !params?.forceWithLease &&
        error instanceof Error &&
        REJECTED_PUSH_PATTERN.test(error.message)
      ) {
        // The remote has commits this copy has not seen: fetch them, so the button offers Sync.
        const fetchMethod: string = 'git.fetch'
        await sendGitRequest(fetchMethod, { pushTarget: params?.pushTarget }).catch(() => undefined)
      }
      throw error
    }
  }
}
