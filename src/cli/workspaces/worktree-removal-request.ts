import { z } from 'zod'
import {
  WORKTREE_REMOVE_BRANCH_POLICY_RUNTIME_CAPABILITY,
  WORKTREE_REMOVE_REFUSE_LIVE_SESSIONS_RUNTIME_CAPABILITY,
  WORKTREE_REMOVE_REPLY_BEFORE_CALLER_STOP_RUNTIME_CAPABILITY
} from '../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type { RuntimeWorktreeRemoveResult } from '../../shared/worktree/catalog/runtime-worktree-contracts'
import { worktreeRemovalReplyTimeoutMs } from '../../shared/worktree/removal/archive-hook-removal-gate'
import { quoteCliCommandArgument } from '../arguments/shell-command-quote'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeClient } from '../runtime/client'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  callerStopUnsupportedError,
  type CallerInRemovalTarget
} from './worktree-removal-caller-in-target'

export type WorktreeRemovalRequest = {
  worktree: string
  hostId: string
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
  const callerFields =
    caller && !request.force
      ? caller.kind === 'terminal'
        ? { callerTerminalHandle: caller.handle }
        : { callerSessionAddress: caller.address }
      : {}
  const legacy = {
    ...legacyRequest,
    // --force waives both PTY-stop proof and the live terminals/agent-sessions refusal (#71855).
    allowUnverifiedPtyStop: request.force,
    ...(!request.force ? { refuseLiveSessions: true } : {}),
    waitForBackgroundRemoval: true
  }
  try {
    return await client.call<RuntimeWorktreeRemoveResult>('worktree.rm', legacy, {
      timeoutMs: worktreeRemovalReplyTimeoutMs(request.runHooks),
      requestSelection: {
        paramsForStatus: (raw) => {
          const parsed = BranchPolicyStatus.safeParse(raw)
          if (!parsed.success) {
            throw new RuntimeClientError(
              'invalid_runtime_response',
              'The Orca host returned an invalid status response.'
            )
          }
          const capabilities = parsed.data.capabilities ?? []
          if (
            caller &&
            !capabilities.includes(WORKTREE_REMOVE_REPLY_BEFORE_CALLER_STOP_RUNTIME_CAPABILITY)
          ) {
            throw callerStopUnsupportedError(caller, request.worktree)
          }
          if (
            !request.force &&
            !capabilities.includes(WORKTREE_REMOVE_REFUSE_LIVE_SESSIONS_RUNTIME_CAPABILITY)
          ) {
            console.error(
              'warning: This Orca host is older and does not refuse removal when terminals or agent sessions are still live.'
            )
          }
          // The host answers once every refusal passed, then stops the caller and deletes.
          const params = caller
            ? { ...legacy, replyBeforeCallerStop: true, ...callerFields }
            : legacy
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
    if (dispatched && error instanceof RuntimeClientError && error.code === 'runtime_timeout') {
      throw new RuntimeClientError(
        'worktree_removal_in_progress',
        `Stopped waiting, but Orca may still be deleting the checkout. Check \`orca worktree show --worktree ${quoteCliCommandArgument(request.worktree)}${serverFlag ? ` ${serverFlag}` : ''}\` before retrying.`
      )
    }
    throw error
  }
}

const BranchPolicyStatus = z.object({ capabilities: z.array(z.string()).optional() })
