import { toEphemeralVmRuntimeRecipeSnapshot } from '../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-timeouts'
import { randomUUID } from 'node:crypto'
import { getEphemeralVmRecipeResultConnection } from '../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipes'
import { listEphemeralVmRuntimesCachedAsync } from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store-async'
import { mutateEphemeralVmRuntime } from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store-mutations'
import type { EphemeralVmRuntimeRecord } from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import {
  ephemeralVmFailure,
  ephemeralVmFailureFromError,
  pickEphemeralVmFailureCode,
  type EphemeralVmFailure
} from '../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-failure-copy'
import type { EphemeralVmRecipeStartFailure } from '../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-runner'
import type {
  ProvisionEphemeralVmRuntimeArgs,
  ProvisionEphemeralVmRuntimeResult
} from './runtime-service'
import { cleanupFailedEphemeralVmStart } from './failed-start-cleanup'

export type EphemeralVmWriteAhead = {
  instanceId: string
  createdAt: number
  /** Set once the create command's process started; before that no VM can exist. */
  launched: boolean
}

// Creates owned by this process; any other `provisioning` record was orphaned by a crash or quit.
const liveProvisionInstanceIds = new Set<string>()

export function isEphemeralVmProvisionLive(instanceId: string): boolean {
  return liveProvisionInstanceIds.has(instanceId)
}

export async function finishEphemeralVmConnection<T>(
  userDataPath: string,
  runtimeId: string,
  connect: () => Promise<T>
): Promise<T> {
  liveProvisionInstanceIds.add(runtimeId)
  try {
    return await connect()
  } catch (error) {
    await markProvisionFailed(userDataPath, runtimeId, ephemeralVmFailureFromError(error)).catch(
      () => undefined
    )
    throw error
  } finally {
    liveProvisionInstanceIds.delete(runtimeId)
  }
}

/** Persist the `provisioning` record before spawning create so a crash cannot leak an untracked VM. */
export async function beginEphemeralVmProvisioning(
  args: ProvisionEphemeralVmRuntimeArgs
): Promise<EphemeralVmWriteAhead> {
  const writeAhead: EphemeralVmWriteAhead = {
    instanceId: `orca-${randomUUID()}`,
    createdAt: args.now ?? Date.now(),
    launched: false
  }
  liveProvisionInstanceIds.add(writeAhead.instanceId)
  try {
    await mutateEphemeralVmRuntime(args.userDataPath, {
      kind: 'begin',
      record: {
        ...baseRuntimeRecord(args, writeAhead),
        status: 'provisioning',
        updatedAt: writeAhead.createdAt
      }
    })
  } catch (error) {
    liveProvisionInstanceIds.delete(writeAhead.instanceId)
    throw error
  }
  return writeAhead
}

export async function endEphemeralVmProvisioning(
  args: ProvisionEphemeralVmRuntimeArgs,
  writeAhead: EphemeralVmWriteAhead,
  error?: unknown
): Promise<void> {
  try {
    if (error !== undefined) {
      await (writeAhead.launched
        ? markProvisionFailed(
            args.userDataPath,
            writeAhead.instanceId,
            ephemeralVmFailureFromError(error)
          )
        : forgetWriteAheadRecord(args.userDataPath, writeAhead.instanceId))
    }
  } catch {
    // Why: surface the original provisioning error; startup reconciliation retries the flip.
  } finally {
    liveProvisionInstanceIds.delete(writeAhead.instanceId)
  }
}

export async function persistFailedEphemeralVmStart(
  args: ProvisionEphemeralVmRuntimeArgs,
  writeAhead: EphemeralVmWriteAhead,
  start: EphemeralVmRecipeStartFailure
): Promise<void> {
  if (!start.recipeResult && !writeAhead.launched) {
    // Why: create never ran (validation failed or it was cancelled first), so no VM can exist.
    await forgetWriteAheadRecord(args.userDataPath, writeAhead.instanceId)
    return
  }
  if (!start.recipeResult) {
    // Why: create may have allocated resources before failing; keep the row so the user can destroy it.
    await markProvisionFailed(args.userDataPath, writeAhead.instanceId, {
      error: start.error,
      ...pickEphemeralVmFailureCode(start)
    })
    return
  }
  const cleaned = await cleanupFailedEphemeralVmStart(args, {
    context: start.context,
    recipeResult: start.recipeResult,
    createdAt: writeAhead.createdAt
  })
  if (cleaned) {
    await mutateEphemeralVmRuntime(args.userDataPath, {
      kind: 'discardDestroyed',
      runtimeId: writeAhead.instanceId
    })
  }
}

export async function persistProvisionedEphemeralVmRuntime(
  args: ProvisionEphemeralVmRuntimeArgs,
  start: Extract<ProvisionEphemeralVmRuntimeResult, { ok: true }>['start'],
  writeAhead: EphemeralVmWriteAhead
): Promise<EphemeralVmRuntimeRecord> {
  const connection = getEphemeralVmRecipeResultConnection(start.result)
  try {
    const saved = await mutateEphemeralVmRuntime(args.userDataPath, {
      kind: 'upsert',
      record: {
        ...baseRuntimeRecord(args, writeAhead),
        status: 'running',
        connectionMode: connection.type,
        updatedAt: args.now ?? Date.now(),
        recipeResult: start.result
      }
    })
    if (!saved) {
      throw new Error(`Could not persist ephemeral VM runtime: ${writeAhead.instanceId}`)
    }
    return saved
  } catch (error) {
    if (args.recipe.checkoutMode) {
      const cleaned = await cleanupFailedEphemeralVmStart(args, {
        context: start.context,
        recipeResult: start.result,
        createdAt: writeAhead.createdAt
      })
      if (cleaned) {
        await mutateEphemeralVmRuntime(args.userDataPath, {
          kind: 'discardDestroyed',
          runtimeId: writeAhead.instanceId
        })
      }
    }
    throw error
  }
}

/** Flip `provisioning` records with no live create in this process to `failed` so Settings offers Destroy. */
export async function reconcileInterruptedEphemeralVmProvisionsOnStartup(
  userDataPath: string
): Promise<void> {
  try {
    await mutateEphemeralVmRuntime(userDataPath, { kind: 'migrateLegacy' })
    const runtimes = await listEphemeralVmRuntimesCachedAsync(userDataPath)
    for (const runtime of runtimes) {
      if (runtime.status === 'provisioning' && !isEphemeralVmProvisionLive(runtime.id)) {
        await markProvisionFailed(
          userDataPath,
          runtime.id,
          ephemeralVmFailure('provisionInterrupted')
        )
      }
    }
  } catch (error) {
    console.warn('[ephemeral-vm] Could not reconcile interrupted provisions:', error)
  }
}

/** Tracked VMs must go through Destroy; only result-less write-ahead rows can be dropped by hand. */
export async function forgetInterruptedEphemeralVmProvision(
  userDataPath: string,
  runtimeId: string
): Promise<void> {
  if (isEphemeralVmProvisionLive(runtimeId)) {
    throw new Error(`Ephemeral VM runtime is still provisioning: ${runtimeId}`)
  }
  await forgetWriteAheadRecord(userDataPath, runtimeId)
}

function markProvisionFailed(
  userDataPath: string,
  runtimeId: string,
  failure: EphemeralVmFailure,
  now = Date.now()
): Promise<EphemeralVmRuntimeRecord | undefined> {
  // cleanupLastError is the row's displayed error, which older builds also render.
  return mutateEphemeralVmRuntime(userDataPath, {
    kind: 'update',
    runtimeId,
    expected: { status: 'provisioning' },
    patch: { status: 'failed', cleanupLastError: failure, updatedAt: now }
  })
}

function baseRuntimeRecord(
  args: ProvisionEphemeralVmRuntimeArgs,
  writeAhead: EphemeralVmWriteAhead
): Omit<EphemeralVmRuntimeRecord, 'status' | 'updatedAt'> {
  return {
    id: writeAhead.instanceId,
    recipeId: args.recipe.id,
    ...toEphemeralVmRuntimeRecipeSnapshot(args.recipe),
    ...(args.repoId ? { repoId: args.repoId } : {}),
    ...(args.repoPath ? { repoPath: args.repoPath } : {}),
    ...(args.projectId ? { projectId: args.projectId } : {}),
    ...(args.workspaceId ? { workspaceId: args.workspaceId } : {}),
    ...(args.workspaceName ? { workspaceName: args.workspaceName } : {}),
    cleanupStatus: args.recipe.destroyDisabled ? 'disabled' : 'not_started',
    ...(args.recipe.destroyDisabled ? { cleanupDisabled: true } : {}),
    createdAt: writeAhead.createdAt
  }
}

async function forgetWriteAheadRecord(userDataPath: string, runtimeId: string): Promise<void> {
  await mutateEphemeralVmRuntime(userDataPath, { kind: 'forget', runtimeId })
}
