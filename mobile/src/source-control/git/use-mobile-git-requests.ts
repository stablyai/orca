import { useCallback } from 'react'
import {
  GIT_WRITE_RPC_METHODS,
  GIT_WRITE_RPC_RESPONSE_TIMEOUT_MS
} from '../../../../src/shared/git/commands/git-write-rpc-timeout'
import {
  type GitUpstreamDivergedProbeMode,
  hasUpstreamPatchIdCollision,
  shouldForcePushWithLeaseForUpstream
} from '../../../../src/shared/git/remotes/git-upstream-status'
import { errorMessage } from '../../../../src/shared/errors/error-message'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { RpcResponse, RpcSuccess } from '../../transport/rpc/rpc-wire-types'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { translate } from '../../i18n/mobile-i18n'
import { hostCopyCodedText } from '../../session/native-chat/host-copy-text'
import { sendMobileGitCommit } from './send-mobile-git-commit'
import { gitStatusHostPayloadSchema, gitUpstreamStatusSchema } from './git-status-reply-schema'
import { isMobileGitUnavailable } from '../changes/mobile-git-status'
import {
  localizedDivergedTwinsPull,
  localizedForcePushWithLease
} from '../workflows/mobile-source-control-count-copy'
import type { MobileGitUpstreamStatus } from './git-status-reply-schema'
import type {
  GitCommitResult,
  GitRequestError
} from '../changes/mobile-source-control-screen-state'

type Params = {
  client: RpcClient | null
  connState: ConnectionState
  worktreeId: string
}

function waitingForHost(): Error {
  return new Error(translate('common.waitingForHost', 'Waiting for host…'))
}

function acceptGitReply<T>(response: RpcResponse): T {
  if (!response.ok) {
    const error: GitRequestError = new Error(
      response.error?.message ||
        translate('sourceControl.useMobileGitRequests.actionFailed', 'Source control action failed')
    )
    error.code = response.error?.code
    throw error
  }
  return (response as RpcSuccess).result as T
}

export function useMobileGitRequests({ client, connState, worktreeId }: Params) {
  const sendGitRequest = useCallback(
    async <T>(method: string, params?: Record<string, unknown>): Promise<T> => {
      if (!client || connState !== 'connected') {
        throw waitingForHost()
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
      return acceptGitReply<T>(response)
    },
    [client, connState, worktreeId]
  )

  const sendCommitRequest = useCallback(
    async (message: string): Promise<{ recovered: boolean }> => {
      if (!client || connState !== 'connected') {
        throw waitingForHost()
      }
      const { reply, recovered } = await sendMobileGitCommit(client, worktreeId, message)
      const result = acceptGitReply<GitCommitResult>(reply)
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

  const runGitSyncSteps = useCallback(
    async (options?: MobileGitSyncOptions) => await runMobileGitSyncSteps(sendGitRequest, options),
    [sendGitRequest]
  )

  return { sendGitRequest, sendCommitRequest, runGitSyncSteps }
}

export type MobileGitSyncOptions = { afterCommit?: boolean }

type SendGitRequest = (method: string, params?: Record<string, unknown>) => Promise<unknown>

function branchStatusUnavailable(): Error {
  return new Error(
    translate('sourceControl.useMobileGitRequests.branchUnavailable', 'Branch status unavailable')
  )
}

// Checked, not cast: an unreadable `ahead` would otherwise skip the push without a word.
async function readUpstreamStatusForSync(
  sendGitRequest: SendGitRequest,
  divergedProbeMode: GitUpstreamDivergedProbeMode
): Promise<MobileGitUpstreamStatus> {
  let reply: unknown
  try {
    reply = await sendGitRequest('git.upstreamStatus', { divergedProbeMode })
  } catch (err) {
    const code = err instanceof Error ? (err as GitRequestError).code : undefined
    const message = errorMessage(err)
    if (!isMobileGitUnavailable(code, message)) {
      throw err
    }
    const status = gitStatusHostPayloadSchema.safeParse(await sendGitRequest('git.status'))
    if (!status.success || !status.data.upstreamStatus) {
      throw branchStatusUnavailable()
    }
    return status.data.upstreamStatus
  }
  const upstream = gitUpstreamStatusSchema.safeParse(reply)
  if (!upstream.success) {
    throw branchStatusUnavailable()
  }
  return upstream.data
}

// Desktop's Sync stops on the same two states.
function syncStoppedNextStep(upstream: MobileGitUpstreamStatus): string | null {
  if (shouldForcePushWithLeaseForUpstream(upstream)) {
    return localizedForcePushWithLease(undefined, upstream.upstreamName)
  }
  return hasUpstreamPatchIdCollision(upstream) && upstream.pullFastForwardOnly !== true
    ? localizedDivergedTwinsPull(upstream.upstreamName)
    : null
}

export async function runMobileGitSyncSteps(
  sendGitRequest: SendGitRequest,
  options?: MobileGitSyncOptions
): Promise<void> {
  await sendGitRequest('git.fetch')
  // After a rebase the remote holds old copies of these commits; a pull would merge them back.
  const nextStep = syncStoppedNextStep(await readUpstreamStatusForSync(sendGitRequest, 'exact'))
  if (nextStep !== null) {
    throw new Error(
      options?.afterCommit
        ? translate(
            'sourceControl.useMobileGitRequests.committedSyncStopped',
            'Committed, but Sync stopped. {{nextStep}}',
            { nextStep }
          )
        : translate(
            'sourceControl.useMobileGitRequests.syncStopped',
            'Sync stopped. {{nextStep}}',
            { nextStep }
          )
    )
  }
  await sendGitRequest('git.pull')
  const nextUpstream = await readUpstreamStatusForSync(sendGitRequest, 'fast')
  if (nextUpstream.ahead > 0) {
    await sendGitRequest('git.push')
  }
}
