import { z } from 'zod'
import {
  WORKTREE_CHILD_WORKER_GUARD_RUNTIME_CAPABILITY,
  WORKTREE_REMOVE_BRANCH_POLICY_RUNTIME_CAPABILITY
} from '../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type { RuntimeWorktreeRemoveResult } from '../../shared/worktree/catalog/runtime-worktree-contracts'
import { worktreeRemovalReplyTimeoutMs } from '../../shared/worktree/removal/archive-hook-removal-gate'
import { printResult } from '../output/command-result-output'
import { printHookWarning, printPreservedBranchWarning } from './worktree-removal-warnings'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeClient } from '../runtime/client'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'

export type WorktreeRemovalReceipt = RuntimeWorktreeRemoveResult & {
  detachedChildWorktreeIds?: readonly string[]
}

export type WorktreeRemovalRequest = {
  worktree: string
  hostId: string
  force: boolean
  deleteBranch?: boolean
  runHooks: boolean
  allowFailedArchiveHook: boolean
}

export function childWorkerGuardForHost(
  capabilities: readonly string[] | undefined,
  force: boolean
): true | undefined {
  if (capabilities?.includes(WORKTREE_CHILD_WORKER_GUARD_RUNTIME_CAPABILITY)) {
    return true
  }
  if (!force) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'The Orca host could not verify child worker activity. Check active workers and update Orca on that host if needed, or use --force to proceed.'
    )
  }
  return undefined
}

/** Callers act on the exit status, so ask the host for Git's outcome rather than acceptance. */
export async function requestWorktreeRemoval(
  client: RuntimeClient,
  request: WorktreeRemovalRequest
): Promise<RuntimeRpcSuccess<WorktreeRemovalReceipt>> {
  let dispatched = false
  const { deleteBranch, ...legacyRequest } = request
  const legacy = {
    ...legacyRequest,
    // --force also waives PTY-stop proof.
    allowUnverifiedPtyStop: request.force,
    waitForBackgroundRemoval: true
  }
  try {
    return await client.call<WorktreeRemovalReceipt>('worktree.rm', legacy, {
      timeoutMs: worktreeRemovalReplyTimeoutMs(request.runHooks),
      requestSelection: {
        paramsForStatus: (raw) => {
          const capabilities = readWorktreeRemovalCapabilities(raw)
          const guardChildWorkers = childWorkerGuardForHost(capabilities, request.force)
          const guarded = guardChildWorkers ? { ...legacy, guardChildWorkers } : legacy
          if (capabilities?.includes(WORKTREE_REMOVE_BRANCH_POLICY_RUNTIME_CAPABILITY)) {
            return deleteBranch === undefined ? guarded : { ...guarded, deleteBranch }
          }
          console.error(
            'warning: This Orca host is older and uses its existing branch policy. Keep-by-default and --delete-branch do not apply.'
          )
          return guarded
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
        `Stopped waiting, but Orca may still be deleting the checkout. Check \`orca worktree show --worktree ${request.worktree}\` before retrying.`
      )
    }
    throw error
  }
}

export function readWorktreeRemovalCapabilities(status: unknown): string[] | undefined {
  const parsed = RemovalStatus.safeParse(status)
  if (!parsed.success) {
    throw new RuntimeClientError(
      'invalid_runtime_response',
      'The Orca host returned an invalid status response.'
    )
  }
  return parsed.data.capabilities
}

const RemovalStatus = z.object({ capabilities: z.array(z.string()).optional() })

export function printWorktreeRemovalResult(
  response: RuntimeRpcSuccess<WorktreeRemovalReceipt>,
  json: boolean,
  force: boolean,
  description?: string
): void {
  const { result } = response
  printHookWarning(result, json)
  printPreservedBranchWarning(result, json)
  const children = Array.isArray(result.detachedChildWorktreeIds)
    ? result.detachedChildWorktreeIds
    : undefined
  const warning =
    force && result.removed && !result.removing && !children
      ? 'The host did not report which children were detached. Inspect the remaining workspaces and update Orca for detachment reports.'
      : undefined
  const receipt = warning
    ? { ...result, warning: [result.warning, warning].filter(Boolean).join(' ') }
    : result
  const lines = [
    'removed: true',
    description,
    children?.length && `Detached child worktrees\n${children.join('\n')}`,
    warning && `warning: ${warning}`
  ]
  printResult({ ...response, result: receipt }, json, (value) =>
    value.removing
      ? 'removed: false\nOrca is still deleting the checkout in the background.'
      : value.removed
        ? lines.filter(Boolean).join('\n')
        : 'Removal is not confirmed.'
  )
}
