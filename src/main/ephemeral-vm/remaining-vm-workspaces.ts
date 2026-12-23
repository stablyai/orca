import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { listEphemeralVmRuntimesAsync } from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store-async'
import { isProvisionedRootRuntime } from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-workspace-owner'
import type { EphemeralVmWorkspaceDeletion } from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import type { RuntimeRpcResponse } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'

export type CallVmEnvironment = (
  environmentId: string,
  method: string,
  params: unknown
) => Promise<RuntimeRpcResponse<unknown>>

const Worktrees = lazyZodSchema(() =>
  z
    .object({
      truncated: z.boolean().optional(),
      worktrees: z.array(
        z
          .object({
            id: z.string(),
            isMainWorktree: z.boolean().optional(),
            removing: z.boolean().optional()
          })
          .passthrough()
      )
    })
    .passthrough()
)

/** Undefined when the environment gave no complete answer, which is not proof it's empty. */
export async function listRemainingVmWorkspaceIds(
  call: CallVmEnvironment,
  environmentId: string,
  deletedWorkspaceId: string
): Promise<string[] | undefined> {
  const listed = await call(environmentId, 'worktree.list', {})
  const parsed = listed.ok ? Worktrees.safeParse(listed.result).data : undefined
  if (!parsed) {
    return undefined
  }
  const remaining = parsed.worktrees
    .filter(
      (worktree) =>
        worktree.isMainWorktree !== true &&
        worktree.removing !== true &&
        worktree.id !== deletedWorkspaceId
    )
    .map((worktree) => worktree.id)
  return remaining.length === 0 && parsed.truncated === true ? undefined : remaining
}

/** The workspace that keeps a VM alive after a deletion, or undefined when nothing shows one. */
export async function findNextVmWorkspaceId(
  userDataPath: string,
  runtimeId: string,
  { workspaceId, lastSeenWorkspaceId }: EphemeralVmWorkspaceDeletion,
  call: CallVmEnvironment
): Promise<string | undefined> {
  const runtime = (await listEphemeralVmRuntimesAsync(userDataPath)).find(
    (entry) => entry.id === runtimeId
  )
  if (
    !runtime ||
    isProvisionedRootRuntime(runtime) ||
    runtime.cleanupStatus === 'succeeded' ||
    runtime.status === 'cleaned' ||
    runtime.status === 'cleanup_pending'
  ) {
    return undefined
  }
  const remaining = runtime.runtimeEnvironmentId
    ? await listRemainingVmWorkspaceIds(call, runtime.runtimeEnvironmentId, workspaceId).catch(
        () => undefined
      )
    : undefined
  return remaining ? remaining[0] : lastSeenWorkspaceId
}
