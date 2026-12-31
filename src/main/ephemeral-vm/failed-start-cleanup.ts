import { toEphemeralVmRuntimeRecipeSnapshot } from '../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-timeouts'
import {
  getEphemeralVmRecipeResultConnection,
  type EphemeralVmRecipeResult
} from '../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipes'
import type { EphemeralVmRuntimeRecord } from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import {
  upsertEphemeralVmRuntime,
  upsertEphemeralVmRuntimeRollbackRecovery
} from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store'
import {
  toCleanupLastErrorFields,
  ephemeralVmFailure,
  ephemeralVmFailureFromError,
  pickEphemeralVmFailureCode,
  type EphemeralVmFailure
} from '../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-failure-copy'
import type { ProvisionEphemeralVmRuntimeArgs } from './runtime-service'
import type { EphemeralVmRecipeContext } from '../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-runner'
import { ShellRecipeDriver } from '../environment-providers/shell-recipe-driver'

type FailedStart = {
  context: EphemeralVmRecipeContext
  recipeResult: EphemeralVmRecipeResult
  createdAt?: number
}

export type FailedStartCleanupResult = {
  cleaned: boolean
  stdout: string
  stderr: string
  stdoutTruncated?: true
  stderrTruncated?: true
}

export async function cleanupFailedEphemeralVmStart(
  args: ProvisionEphemeralVmRuntimeArgs,
  start: FailedStart
): Promise<FailedStartCleanupResult> {
  const cleanup = await runFailedStartCleanup(args, start)
  if (cleanup.cleaned) {
    return cleanup
  }
  const cleanupError = cleanup.error ?? ephemeralVmFailure('destroyFailed')

  const now = args.now ?? Date.now()
  const connection = getEphemeralVmRecipeResultConnection(start.recipeResult)
  const recovery: EphemeralVmRuntimeRecord = {
    id: start.context.instanceId ?? start.context.recipeId,
    recipeId: args.recipe.id,
    recipe: toEphemeralVmRuntimeRecipeSnapshot(args.recipe),
    ...(args.repoId ? { repoId: args.repoId } : {}),
    ...(args.repoPath ? { repoPath: args.repoPath } : {}),
    ...(args.projectId ? { projectId: args.projectId } : {}),
    ...(args.workspaceId ? { workspaceId: args.workspaceId } : {}),
    ...(args.workspaceName ? { workspaceName: args.workspaceName } : {}),
    status: 'cleanup_failed',
    connectionMode: connection.type,
    cleanupStatus: args.recipe.destroyDisabled ? 'disabled' : 'failed',
    ...(args.recipe.destroyDisabled ? { cleanupDisabled: true } : {}),
    cleanupLastAttemptAt: now,
    ...toCleanupLastErrorFields(cleanupError),
    createdAt: start.createdAt ?? now,
    updatedAt: now,
    recipeResult: start.recipeResult
  }
  try {
    upsertEphemeralVmRuntime(args.userDataPath, recovery)
  } catch (error) {
    if (!args.recipe.checkoutMode) {
      throw error
    }
    // Retain cleanup retry metadata even if the companion feature file is unreadable.
    upsertEphemeralVmRuntimeRollbackRecovery(args.userDataPath, recovery)
  }
  return { ...cleanup, cleaned: false }
}

async function runFailedStartCleanup(
  args: ProvisionEphemeralVmRuntimeArgs,
  start: FailedStart
): Promise<FailedStartCleanupResult & { error: EphemeralVmFailure | null }> {
  try {
    const cleanup = await new ShellRecipeDriver(args.recipe, args.repoPath).runDestroy({
      context: start.context,
      envToDelete: args.envToDelete,
      recipeResult: start.recipeResult,
      signal: args.signal,
      onStdout: args.onStdout,
      onStderr: args.onStderr
    })
    const output = {
      cleaned: cleanup.ok,
      stdout: cleanup.stdout,
      stderr: cleanup.stderr,
      ...(cleanup.stdoutTruncated ? { stdoutTruncated: true as const } : {}),
      ...(cleanup.stderrTruncated ? { stderrTruncated: true as const } : {})
    }
    if (cleanup.ok && !cleanup.skipped) {
      return { ...output, cleaned: true, error: null }
    }
    if (cleanup.ok) {
      return { ...output, cleaned: false, error: ephemeralVmFailure('destroyDisabled') }
    }
    return {
      ...output,
      cleaned: false,
      error: cleanup.error
        ? { error: cleanup.error, ...pickEphemeralVmFailureCode(cleanup) }
        : ephemeralVmFailure('destroyFailed')
    }
  } catch (error) {
    return {
      cleaned: false,
      stdout: '',
      stderr: '',
      error: ephemeralVmFailureFromError(error)
    }
  }
}
