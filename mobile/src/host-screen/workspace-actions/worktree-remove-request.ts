import { worktreeRemovalReplyTimeoutMs } from '#shared/worktree/removal/archive-hook-removal-gate'
import { RECIPE_REMOVAL_REPLY_TIMEOUT_MS } from '#shared/remote-runtime/ephemeral-vm-recipes/recipe-host-removal'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import type { keptCheckoutCertainty } from '#shared/worktree/create-types'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { folderWorkspaceRemove, worktreeRemove } from '../host-screen-operations'

type WorktreeRemoveHooks = {
  /** The script version the user approved; the host runs no other. Older hosts strip it. */
  approvedArchiveHash?: string
  runHooks: boolean
  allowFailedArchiveHook?: true
}

/** Without `force` a current host refuses, before the archive script runs, a checkout with changes the sheet did not show. */
type WorktreeRemoveOptions = WorktreeRemoveHooks & { force: boolean }

type RemovedRow = Pick<Worktree, 'worktreeId' | 'worktreeInstanceId' | 'recipeEnvironment'>

type WorktreeRemoveRequest =
  | {
      kind: 'folder'
      params: WorktreeRemoveHooks & { folderWorkspaceId: string; requireUniqueId: true }
      timeoutMs: number
    }
  | {
      kind: 'worktree'
      params: WorktreeRemoveHooks & {
        worktree: string
        force: true
        keepUncommittedChanges?: true
        destroyHost?: true
        /** The workspace the user saw: the host refuses another one now at its path. Older hosts strip it. */
        worktreeInstanceId?: string
      }
      timeoutMs: number
    }

/** The phone's delete: a folder row leaves Orca as desktop's Remove Workspace does (git cannot select it); a row
 *  the desktop tagged with its recipe environment also asks for that environment's destroy, which the delete sheet named. */
function buildWorktreeRemoveRequest(
  item: RemovedRow,
  { force, ...hooks }: WorktreeRemoveOptions
): WorktreeRemoveRequest {
  const scope = parseWorkspaceKey(item.worktreeId)
  if (scope?.type === 'folder') {
    return {
      kind: 'folder',
      // Like the CLI: an id two folder workspaces share is refused, never guessed.
      params: { folderWorkspaceId: scope.folderWorkspaceId, requireUniqueId: true, ...hooks },
      timeoutMs: worktreeRemovalReplyTimeoutMs(hooks.runHooks)
    }
  }
  const destroysEnvironment = item.recipeEnvironment !== undefined
  return {
    kind: 'worktree',
    params: {
      worktree: `id:${item.worktreeId}`,
      // The host checks for unshown changes itself; an older one strips that field and deletes as before.
      force: true,
      ...(force ? {} : { keepUncommittedChanges: true }),
      ...hooks,
      ...(destroysEnvironment ? { destroyHost: true } : {}),
      ...(item.worktreeInstanceId ? { worktreeInstanceId: item.worktreeInstanceId } : {})
    },
    // The host runs the archive hook, and here the recipe's destroy step, before it replies (#19334).
    timeoutMs: destroysEnvironment
      ? RECIPE_REMOVAL_REPLY_TIMEOUT_MS
      : worktreeRemovalReplyTimeoutMs(hooks.runHooks)
  }
}

export type WorktreeKeptCertainty = Exclude<ReturnType<typeof keptCheckoutCertainty>, 'none'>

type WorktreeRemoveOutcome =
  | { accepted: true }
  /** `kept`: the host answered without an error but left the workspace in place. */
  | {
      accepted: false
      kept?: WorktreeKeptCertainty
      refusal?: { code: string; message: string; data?: unknown }
    }

/** Sends the delete to the row's host; a refusal carries the host's code and message. */
export async function requestWorktreeRemove(
  client: RpcClient,
  item: RemovedRow,
  removal: WorktreeRemoveOptions,
  beforeSend: () => void
): Promise<WorktreeRemoveOutcome> {
  const request = buildWorktreeRemoveRequest(item, removal)
  // A delete left waiting for a connection would run on a reconnect the user no longer expects.
  const options = { timeoutMs: request.timeoutMs, failWhenDisconnected: true, beforeSend }
  if (request.kind === 'folder') {
    const reply = await folderWorkspaceRemove.request(client, request.params, options)
    return folderWorkspaceRemove.interpret(reply).accepted ? { accepted: true } : refused(reply)
  }
  const reply = await worktreeRemove.request(client, request.params, options)
  const read = worktreeRemove.interpret(reply)
  if (!read.accepted) {
    return refused(reply)
  }
  return read.value === 'none' ? { accepted: true } : { accepted: false, kept: read.value }
}

function refused(reply: RpcResponse): WorktreeRemoveOutcome {
  return reply.ok ? { accepted: false } : { accepted: false, refusal: reply.error }
}
