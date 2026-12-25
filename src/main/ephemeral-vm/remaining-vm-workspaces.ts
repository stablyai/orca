import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { listEphemeralVmRuntimesAsync } from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store-async'
import {
  isProvisionedRootRuntime,
  isShortcutRootCleanupOwner,
  requiresShortcutRootCleanup
} from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-workspace-owner'
import type {
  EphemeralVmRuntimeRecord,
  EphemeralVmWorkspaceDeletion
} from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import type { RuntimeRpcResponse } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { listVmRuntimeEnvironments } from './vm-runtime-environments'
import { splitWorktreeId } from '../../shared/worktree/id'
import { normalizeRuntimePathForComparison } from '../../shared/file-access/cross-platform-path'
import { getEphemeralVmRecipeResultProjectRoot } from '../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipes'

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

const Projects = lazyZodSchema(() =>
  z.object({ projects: z.array(z.object({ sourceRepoIds: z.array(z.string()) })) })
)
const DetectedWorktrees = lazyZodSchema(() =>
  Worktrees.extend({
    repoId: z.string(),
    authoritative: z.literal(true),
    verifiedNow: z.literal(true),
    source: z.literal('git')
  })
)

async function requireOnlyShortcutRoot(
  call: CallVmEnvironment,
  environmentId: string,
  workspaceId: string,
  expectedPath: string
): Promise<void> {
  const unavailable = new Error(
    'Orca couldn’t verify the VM’s workspaces. If the VM is asleep, open it to wake it, then retry deletion.'
  )
  const identity = splitWorktreeId(workspaceId)
  if (
    !identity ||
    normalizeRuntimePathForComparison(identity.worktreePath) !==
      normalizeRuntimePathForComparison(expectedPath)
  ) {
    throw new Error('The checkout no longer matches the original VM. The VM was kept.')
  }
  const { repoId } = identity
  const projects = await call(environmentId, 'project.list', { deferInlineIcons: true }).catch(
    () => undefined
  )
  const listed = projects?.ok ? Projects.safeParse(projects.result).data : undefined
  if (!listed || listed.projects.length === 0) {
    throw unavailable
  }
  if (
    listed.projects.length !== 1 ||
    listed.projects[0].sourceRepoIds.length !== 1 ||
    listed.projects[0].sourceRepoIds[0] !== repoId
  ) {
    throw new Error(
      'The VM’s project inventory changed. Only a VM with its original project can be deleted here.'
    )
  }
  // The guest must acknowledge an uncached scan of its only registered repository.
  const detected = await call(environmentId, 'worktree.detectedList', {
    repo: `id:${repoId}`,
    verifyNow: true
  }).catch(() => undefined)
  const scan = detected?.ok ? DetectedWorktrees.safeParse(detected.result).data : undefined
  if (!scan || scan.repoId !== repoId || scan.truncated === true) {
    throw unavailable
  }
  const [root] = scan.worktrees
  if (
    scan.worktrees.length !== 1 ||
    root.id !== workspaceId ||
    !root.isMainWorktree ||
    root.removing
  ) {
    throw new Error(
      'The VM’s checkout inventory changed. It must contain only the original workspace.'
    )
  }
}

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

/** Keep or transfer a worktree VM; reject shortcut-root deletion unless its guest inventory is safe. */
export async function findVmKeptAfterDeletion(
  userDataPath: string,
  runtimeId: string,
  { workspaceId, lastSeenWorkspaceId, shortcutRoot }: EphemeralVmWorkspaceDeletion,
  /** Null once the saved server was replaced: its list then describes another VM. */
  pairingRevision: number | null | undefined,
  call: CallVmEnvironment
): Promise<
  | {
      runtime: EphemeralVmRuntimeRecord
      nextOwner?: Pick<EphemeralVmRuntimeRecord, 'workspaceId' | 'runtimeEnvironmentId'>
    }
  | undefined
> {
  const runtimes = await listEphemeralVmRuntimesAsync(userDataPath)
  const runtime = runtimes.find((entry) => entry.id === runtimeId)
  if (shortcutRoot || (runtime && requiresShortcutRootCleanup(runtime))) {
    if (
      !shortcutRoot ||
      !runtime?.runtimeEnvironmentId ||
      !runtime.recipeResult ||
      runtime.workspaceId !== workspaceId ||
      pairingRevision == null ||
      !isShortcutRootCleanupOwner(runtime) ||
      runtimes.some(
        (other) =>
          other.id !== runtime.id &&
          (other.runtimeEnvironmentId === runtime.runtimeEnvironmentId ||
            (runtime.sshTargetId !== undefined && other.sshTargetId === runtime.sshTargetId))
      )
    ) {
      throw new Error('Orca couldn’t verify ownership of this VM. The VM was kept.')
    }
    if (runtime.cleanupStatus !== 'succeeded') {
      if (runtime.status === 'suspended') {
        throw new Error('This VM is asleep. Open its workspace to wake it, then retry deletion.')
      }
      await requireOnlyShortcutRoot(
        call,
        runtime.runtimeEnvironmentId,
        workspaceId,
        getEphemeralVmRecipeResultProjectRoot(runtime.recipeResult)
      )
    }
    return undefined
  }
  if (
    !runtime ||
    isProvisionedRootRuntime(runtime) ||
    runtime.cleanupStatus === 'succeeded' ||
    runtime.status === 'cleaned' ||
    runtime.status === 'cleanup_pending'
  ) {
    return undefined
  }
  if (pairingRevision === null) {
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
    nextOwner: nextWorkspaceId ? { workspaceId: nextWorkspaceId, runtimeEnvironmentId } : undefined
  }
}
