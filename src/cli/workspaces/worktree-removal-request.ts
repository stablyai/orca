import type { CleanupConditions } from '#shared/rpc-contract/workspaces/cleanup-preconditions'
import { requireCleanupCapability, separateCleanupSocketRefusal } from './cleanup-conditions'
import {
  WORKTREE_REMOVE_BRANCH_POLICY_RUNTIME_CAPABILITY,
  WORKTREE_REMOVE_REPLY_BEFORE_CALLER_STOP_RUNTIME_CAPABILITY
} from '../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type { RuntimeWorktreeRemoveResult } from '../../shared/worktree/catalog/runtime-worktree-contracts'
import { worktreeRemovalReplyTimeoutMs } from '../../shared/worktree/removal/archive-hook-removal-gate'
import { quoteCliCommandArgument } from '../arguments/shell-command-quote'
import { isReplyLost } from '../runtime/connection/client-error-recovery'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeClient } from '../runtime/client'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  callerStopUnsupportedError,
  type CallerInRemovalTarget
} from './worktree-removal-caller-in-target'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

export type WorktreeRemovalRequest = {
  worktree: string
  hostId: string
  preconditions?: CleanupConditions
  force: boolean
  deleteBranch?: boolean
  runHooks: boolean
  allowFailedArchiveHook: boolean
  /** The caller's own terminal or session belongs to the target; the host must answer before stopping it. */
  caller?: CallerInRemovalTarget
}

/** Callers act on the exit status, so ask the host for Git's outcome rather than acceptance. */
export async function requestWorktreeRemoval(
  client: RuntimeClient,
  request: WorktreeRemovalRequest,
  /** Repeated in the timeout hint, so the check reaches the host that is deleting. */
  serverFlag?: string
): Promise<RuntimeRpcSuccess<RuntimeWorktreeRemoveResult>> {
  let dispatched = false
  const { deleteBranch, caller, ...legacyRequest } = request
  const legacy = {
    ...legacyRequest,
    // --force also waives PTY-stop proof.
    allowUnverifiedPtyStop: request.force,
    waitForBackgroundRemoval: true
  }
  try {
    return await client.call<RpcResultByMethod['worktree.rm']>('worktree.rm', legacy, {
      timeoutMs: worktreeRemovalReplyTimeoutMs(request.runHooks),
      requestSelection: {
        ...(request.preconditions ? { separateSocketRefusal: separateCleanupSocketRefusal } : {}),
        paramsForStatus: (raw) => {
          if (request.preconditions) {
            requireCleanupCapability(raw, [WORKTREE_REMOVE_BRANCH_POLICY_RUNTIME_CAPABILITY])
          }
          const capabilities = parseBranchPolicyCapabilities(raw)
          if (capabilities === null) {
            throw new RuntimeClientError(
              'invalid_runtime_response',
              'The Orca host returned an invalid status response.'
            )
          }
          if (
            caller &&
            !capabilities.includes(WORKTREE_REMOVE_REPLY_BEFORE_CALLER_STOP_RUNTIME_CAPABILITY)
          ) {
            throw callerStopUnsupportedError(caller, request.worktree)
          }
          // The host answers once every refusal passed, then stops the caller and deletes.
          const params = caller ? { ...legacy, replyBeforeCallerStop: true } : legacy
          if (capabilities.includes(WORKTREE_REMOVE_BRANCH_POLICY_RUNTIME_CAPABILITY)) {
            return deleteBranch === undefined ? params : { ...params, deleteBranch }
          }
          console.error(
            'warning: This Orca host is older and uses its existing branch policy. Keep-by-default and --delete-branch do not apply.'
          )
          return params
        },
        onDispatch: () => {
          dispatched = true
        }
      }
    })
  } catch (error) {
    // The host keeps deleting after this client stops waiting.
    if (dispatched && isReplyLost(error)) {
      throw new RuntimeClientError(
        'worktree_removal_in_progress',
        `Stopped waiting, but Orca may still be deleting the checkout. Check \`orca worktree show --worktree ${quoteCliCommandArgument(request.worktree)}${serverFlag ? ` ${serverFlag}` : ''}\` before retrying.`
      )
    }
    throw error
  }
}

function parseBranchPolicyCapabilities(raw: unknown): readonly string[] | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null
  }
  if (!('capabilities' in raw) || raw.capabilities === undefined) {
    return []
  }
  if (!Array.isArray(raw.capabilities)) {
    return null
  }
  const result: string[] = []
  for (let i = 0; i < raw.capabilities.length; i += 1) {
    const entry: unknown = raw.capabilities[i]
    if (typeof entry !== 'string') {
      return null
    }
    result.push(entry)
  }
  return result
}
