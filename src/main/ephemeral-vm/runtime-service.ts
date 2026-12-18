import type { OrcaVmRecipe } from '../../shared/workspace-setup/orca-yaml-hook-types'
import { isDeviceRestricted } from '../../shared/orca-profiles/managed-device-policy'
import {
  listEphemeralVmRuntimes,
  updateEphemeralVmRuntimeStatus
} from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store'
import type { EphemeralVmRuntimeRecord } from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import type {
  EphemeralVmRecipeContext,
  EphemeralVmRecipeStartFailure,
  EphemeralVmRecipeStartSuccess
} from '../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-runner'
import { ShellRecipeDriver } from '../environment-providers/shell-recipe-driver'
import {
  beginEphemeralVmProvisioning,
  endEphemeralVmProvisioning,
  isEphemeralVmProvisionLive,
  persistFailedEphemeralVmStart,
  persistProvisionedEphemeralVmRuntime
} from './runtime-provisioning-persistence'
import { getProvisionedRootResumeIntegrityError } from './resume-integrity'
import { runControlledEphemeralVmRuntimeCleanup } from './runtime-cleanup-control'
import {
  ephemeralVmFailure,
  ephemeralVmFailureFromError,
  pickEphemeralVmFailureCode,
  type EphemeralVmFailure
} from '../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-failure-copy'

export type ProvisionEphemeralVmRuntimeArgs = {
  userDataPath: string
  repoPath: string
  recipe: OrcaVmRecipe
  repoId?: string
  projectId?: string
  workspaceId?: string
  workspaceName?: string
  repoUrl?: string
  branch?: string
  ref?: string
  expectedRefHead?: string
  orcaVersion?: string
  extraEnv?: Record<string, string>
  now?: number
  signal?: AbortSignal
  onStdout?: (chunk: string) => void
  onStderr?: (chunk: string) => void
}

export type ProvisionEphemeralVmRuntimeResult =
  | {
      ok: true
      start: EphemeralVmRecipeStartSuccess
      runtime: EphemeralVmRuntimeRecord
    }
  | {
      ok: false
      start: EphemeralVmRecipeStartFailure
    }

export type CleanupEphemeralVmRuntimeArgs = {
  userDataPath: string
  repoPath: string
  recipe: OrcaVmRecipe
  runtimeId: string
  now?: number
  signal?: AbortSignal
  onStdout?: (chunk: string) => void
  onStderr?: (chunk: string) => void
}

export type CleanupEphemeralVmRuntimeResult =
  | {
      ok: true
      runtime: EphemeralVmRuntimeRecord
      skipped: boolean
    }
  | {
      ok: false
      runtime: EphemeralVmRuntimeRecord
      error: string
    }

export type SuspendEphemeralVmRuntimeResult =
  | {
      ok: true
      runtime: EphemeralVmRuntimeRecord
      skipped: boolean
    }
  | ({
      ok: false
      runtime: EphemeralVmRuntimeRecord
    } & EphemeralVmFailure)

/** Same shape as suspend: success may be a skipped no-op; failure carries the coded reason. */
export type ResumeEphemeralVmRuntimeResult = SuspendEphemeralVmRuntimeResult

export async function provisionEphemeralVmRuntime(
  args: ProvisionEphemeralVmRuntimeArgs
): Promise<ProvisionEphemeralVmRuntimeResult> {
  const writeAhead = beginEphemeralVmProvisioning(args)
  try {
    const start = await new ShellRecipeDriver(args.recipe, args.repoPath).runCreate({
      context: {
        projectId: args.projectId,
        workspaceId: args.workspaceId,
        workspaceName: args.workspaceName,
        repoUrl: args.repoUrl,
        branch: args.branch,
        ref: args.ref,
        expectedRefHead: args.expectedRefHead,
        orcaVersion: args.orcaVersion,
        instanceId: writeAhead.instanceId
      },
      ...(args.extraEnv && Object.keys(args.extraEnv).length > 0 ? { env: args.extraEnv } : {}),
      signal: args.signal,
      onSpawn: () => {
        writeAhead.launched = true
      },
      onStdout: args.onStdout,
      onStderr: args.onStderr
    })
    if (!start.ok) {
      await persistFailedEphemeralVmStart(args, writeAhead, start)
      endEphemeralVmProvisioning(args, writeAhead)
      return { ok: false, start }
    }
    const runtime = await persistProvisionedEphemeralVmRuntime(args, start, writeAhead)
    endEphemeralVmProvisioning(args, writeAhead)
    return { ok: true, start, runtime }
  } catch (error) {
    endEphemeralVmProvisioning(args, writeAhead, error)
    throw error
  }
}

export function cleanupEphemeralVmRuntime(
  args: CleanupEphemeralVmRuntimeArgs
): Promise<CleanupEphemeralVmRuntimeResult> {
  return runControlledEphemeralVmRuntimeCleanup({
    userDataPath: args.userDataPath,
    runtimeId: args.runtimeId,
    signal: args.signal,
    run: (signal) => cleanupEphemeralVmRuntimeOnce({ ...args, signal })
  })
}

function requireRuntime(runtimes: readonly EphemeralVmRuntimeRecord[], id: string) {
  const runtime = runtimes.find((entry) => entry.id === id)
  if (!runtime) {
    throw new Error(`Unknown ephemeral VM runtime: ${id}`)
  }
  return runtime
}

async function cleanupEphemeralVmRuntimeOnce(
  args: CleanupEphemeralVmRuntimeArgs
): Promise<CleanupEphemeralVmRuntimeResult> {
  const existing = requireRuntime(listEphemeralVmRuntimes(args.userDataPath), args.runtimeId)
  if (existing.status === 'provisioning' && isEphemeralVmProvisionLive(existing.id)) {
    throw new Error(`Ephemeral VM runtime is still provisioning: ${existing.id}`)
  }
  if (existing.status === 'cleaned') {
    return {
      ok: true,
      runtime: existing,
      skipped: existing.cleanupStatus === 'disabled'
    }
  }

  const now = args.now ?? Date.now()
  const fail = (failure: EphemeralVmFailure): CleanupEphemeralVmRuntimeResult => {
    const failed = updateEphemeralVmRuntimeStatus(args.userDataPath, existing.id, {
      status: 'cleanup_failed',
      cleanupStatus: 'failed',
      cleanupLastAttemptAt: now,
      cleanupLastError: failure,
      updatedAt: Date.now()
    })
    return { ok: false, runtime: failed, error: failure.error }
  }
  if (
    args.recipe.destroy &&
    !args.recipe.destroyDisabled &&
    isDeviceRestricted('disableRemoteWorkspaces')
  ) {
    const error =
      'VM cleanup is blocked by device policy. The remote VM and its data may still exist at the provider; destroy it at the provider or restore remote workspaces and retry cleanup.'
    return fail({ error })
  }
  const running = updateEphemeralVmRuntimeStatus(args.userDataPath, existing.id, {
    status: 'cleanup_pending',
    cleanupStatus: args.recipe.destroyDisabled ? 'disabled' : 'running',
    cleanupLastAttemptAt: now,
    cleanupLastError: null,
    updatedAt: now
  })
  let cleanup
  try {
    cleanup = await new ShellRecipeDriver(args.recipe, args.repoPath).runDestroy({
      context: contextFromRuntime(args.repoPath, running),
      recipeResult: running.recipeResult,
      signal: args.signal,
      onStdout: args.onStdout,
      onStderr: args.onStderr
    })
  } catch (error) {
    return fail(ephemeralVmFailureFromError(error))
  }

  if (!cleanup.ok) {
    return fail(
      cleanup.error
        ? { error: cleanup.error, ...pickEphemeralVmFailureCode(cleanup) }
        : ephemeralVmFailure('destroyFailed')
    )
  }

  const cleaned = updateEphemeralVmRuntimeStatus(args.userDataPath, existing.id, {
    status: 'cleaned',
    cleanupStatus: cleanup.skipped ? 'disabled' : 'succeeded',
    cleanupLastError: null,
    updatedAt: Date.now()
  })
  return { ok: true, runtime: cleaned, skipped: cleanup.skipped }
}

export async function suspendEphemeralVmRuntime(
  args: CleanupEphemeralVmRuntimeArgs
): Promise<SuspendEphemeralVmRuntimeResult> {
  const existing = requireRuntime(listEphemeralVmRuntimes(args.userDataPath), args.runtimeId)
  if (!existing.recipeResult) {
    throw new Error(`Ephemeral VM runtime never finished provisioning: ${args.runtimeId}`)
  }
  const suspend = await new ShellRecipeDriver(args.recipe, args.repoPath).runSuspend({
    context: contextFromRuntime(args.repoPath, existing),
    recipeResult: existing.recipeResult,
    signal: args.signal,
    onStdout: args.onStdout,
    onStderr: args.onStderr
  })

  if (!suspend.ok) {
    const failure = {
      error: suspend.error ?? 'Suspend failed.',
      ...pickEphemeralVmFailureCode(suspend)
    }
    return recordLifecycleFailure(args.userDataPath, existing.id, 'suspend_failed', failure)
  }

  const suspended = updateEphemeralVmRuntimeStatus(args.userDataPath, existing.id, {
    status: suspend.skipped ? existing.status : 'suspended',
    ...(suspend.skipped ? {} : { lifecycleLastError: null }),
    updatedAt: Date.now()
  })
  return { ok: true, runtime: suspended, skipped: suspend.skipped }
}

export async function resumeEphemeralVmRuntime(
  args: CleanupEphemeralVmRuntimeArgs
): Promise<ResumeEphemeralVmRuntimeResult> {
  const existing = requireRuntime(listEphemeralVmRuntimes(args.userDataPath), args.runtimeId)
  if (!existing.recipeResult) {
    throw new Error(`Ephemeral VM runtime never finished provisioning: ${args.runtimeId}`)
  }
  const resume = await new ShellRecipeDriver(args.recipe, args.repoPath).runResume({
    context: contextFromRuntime(args.repoPath, existing),
    recipeResult: existing.recipeResult,
    signal: args.signal,
    onStdout: args.onStdout,
    onStderr: args.onStderr
  })

  if (!resume.ok) {
    const failure = { error: resume.error, ...pickEphemeralVmFailureCode(resume) }
    return recordLifecycleFailure(args.userDataPath, existing.id, 'resume_failed', failure)
  }

  const resumeIntegrityError = resume.skipped
    ? null
    : getProvisionedRootResumeIntegrityError(existing.recipeResult, resume.result)
  if (resumeIntegrityError) {
    return recordLifecycleFailure(args.userDataPath, existing.id, 'resume_failed', {
      error: resumeIntegrityError
    })
  }

  const runtime = updateEphemeralVmRuntimeStatus(args.userDataPath, existing.id, {
    status: 'running',
    lifecycleLastError: null,
    ...(!resume.skipped ? { recipeResult: resume.result } : {}),
    updatedAt: Date.now()
  })
  return { ok: true, runtime, skipped: resume.skipped }
}

/** Persist the failed status with its reason so the sidebar can explain it after a restart. */
function recordLifecycleFailure(
  userDataPath: string,
  runtimeId: string,
  status: 'suspend_failed' | 'resume_failed',
  failure: EphemeralVmFailure
): { ok: false; runtime: EphemeralVmRuntimeRecord } & EphemeralVmFailure {
  const runtime = updateEphemeralVmRuntimeStatus(userDataPath, runtimeId, {
    status,
    lifecycleLastError: failure,
    updatedAt: Date.now()
  })
  return { ok: false, runtime, ...failure }
}

function contextFromRuntime(
  repoPath: string,
  runtime: EphemeralVmRuntimeRecord
): EphemeralVmRecipeContext {
  return {
    instanceId: runtime.id,
    recipeId: runtime.recipeId,
    projectId: runtime.projectId,
    workspaceId: runtime.workspaceId,
    workspaceName: runtime.workspaceName,
    repoPath
  }
}
