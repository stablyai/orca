import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { listEphemeralVmRuntimesAsync } from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store-async'
import { isProvisionedRootRuntime } from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-workspace-owner'
import type {
  EphemeralVmRuntimeRecord,
  EphemeralVmRuntimeStatusPatch,
  EphemeralVmWorkspaceDeletion
} from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import type { RuntimeRpcResponse } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { listVmRuntimeEnvironments } from './vm-runtime-environments'
import { hasPendingRelayedRemoval } from './relayed-workspace-removal'

export type CallVmEnvironment = (
  environmentId: string,
  method: string,
  params: unknown
) => Promise<RuntimeRpcResponse<unknown>>

const Worktrees = lazyZodSchema(() =>
  z
    .object({
      truncated: z.boolean().optional(),
      vmCommitsOnRemotes: z.literal(true).optional(),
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
async function listRemainingVmWorkspaceIds(
  call: CallVmEnvironment,
  environmentId: string,
  deletedWorkspaceId: string
): Promise<string[] | undefined> {
  const listed = await call(environmentId, 'worktree.list', { vmCleanupFor: deletedWorkspaceId })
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
  if (!remaining.length && (parsed.truncated || !parsed.vmCommitsOnRemotes)) {
    return undefined
  }
  return remaining
}

/** A retained VM and the change to persist, or undefined when automatic cleanup can proceed. */
export async function findVmKeptAfterDeletion(
  userDataPath: string,
  runtimeOrId: EphemeralVmRuntimeRecord | string,
  { workspaceId, lastSeenWorkspaceId, keepForCommitRecovery }: EphemeralVmWorkspaceDeletion,
  /** Null once the saved server was replaced: its list then describes another VM. */
  pairingRevision: number | null | undefined,
  call: CallVmEnvironment
): Promise<
  | {
      runtime: EphemeralVmRuntimeRecord
      update?: Pick<
        EphemeralVmRuntimeStatusPatch,
        'workspaceId' | 'runtimeEnvironmentId' | 'keepForCommitRecovery'
      >
    }
  | undefined
> {
  const runtime =
    typeof runtimeOrId === 'string'
      ? (await listEphemeralVmRuntimesAsync(userDataPath)).find((entry) => entry.id === runtimeOrId)
      : runtimeOrId
  if (!runtime) {
    return undefined
  }
  if (
    isProvisionedRootRuntime(runtime) ||
    runtime.cleanupStatus === 'succeeded' ||
    runtime.status === 'cleaned'
  ) {
    return keepForCommitRecovery ? { runtime } : undefined
  }
  if (pairingRevision === null || runtime.keepForCommitRecovery) {
    return { runtime }
  }
  // A retry after a lost reply sees only selector_not_found, with no recovery details.
  if (keepForCommitRecovery) {
    return { runtime, update: { keepForCommitRecovery: true } }
  }
  if (hasPendingRelayedRemoval(userDataPath, runtime)) {
    return { runtime }
  }
  const runtimeEnvironmentId =
    runtime.runtimeEnvironmentId ??
    (await listVmRuntimeEnvironments(userDataPath, runtime).catch(() => []))[0]?.id
  const remaining = runtimeEnvironmentId
    ? await listRemainingVmWorkspaceIds(call, runtimeEnvironmentId, workspaceId).catch(
        () => undefined
      )
    : undefined
  if (remaining?.length === 0) {
    return undefined
  }
  const nextWorkspaceId = remaining?.[0] ?? lastSeenWorkspaceId
  return {
    runtime,
    update: nextWorkspaceId
      ? {
          workspaceId: nextWorkspaceId,
          runtimeEnvironmentId: runtime.runtimeEnvironmentId ? undefined : runtimeEnvironmentId
        }
      : undefined
  }
}
