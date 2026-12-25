import { app, type IpcMainInvokeEvent } from 'electron'
import type { Store } from '../../persistence/loading-store/store'
import { getEphemeralVmRecipeResultConnection } from '../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipes'
import {
  getEphemeralVmRecipeResultWarnings,
  type EphemeralVmRecipeResultWarning
} from '../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-diagnostics'
import { redactEphemeralVmRecipeDiagnosticText } from '../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-diagnostic-redaction'
import { getProvisionedRootRecipeRepoUrl } from '../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-repo-url'
import { updateEphemeralVmRuntimeStatus } from '../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store'
import {
  requireEphemeralVmRecipeResult,
  type EphemeralVmProvisionedRuntimeRecord,
  type EphemeralVmRuntimeRecord
} from '../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import { addEnvironmentFromPairingCode } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import {
  redactRuntimeEnvironment,
  type PublicKnownRuntimeEnvironment
} from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import { provisionEphemeralVmRuntime } from '../../ephemeral-vm/runtime-service'
import { cleanupOwnedEphemeralVmRuntime } from '../../ephemeral-vm/owned-runtime-cleanup'
import { connectRuntimeOwnedSshTarget } from '../../ephemeral-vm/runtime-ssh'
import { getRecipeRepo, resolveRecipeForRepo } from './ephemeral-vm-recipe-context'
import type { PluginService } from '../../plugins/plugin-service'
import { getApprovedPluginVmRecipes } from '../../plugins/contributions/plugin-approved-vm-recipes'
import {
  resolveProvisionedRootRemoteDefault,
  resolveProvisionedRootSource
} from '../../ephemeral-vm/provisioned-root-source'
import { resolveProjectRuntimeContext } from '../../runtime/project-context/project-runtime-context-resolver'
import { getRuntimeEnvironmentRegistryRoot } from '../runtime-environments/catalog/runtime-environment-registry-root'
import {
  ephemeralVmFailure,
  pickEphemeralVmFailureCode,
  type EphemeralVmFailure
} from '../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-failure-copy'
import { errorMessage } from '../../../shared/errors/error-message'
import { PrioritySemaphore } from '../../../shared/concurrency/priority-semaphore'

export type EphemeralVmProvisionIpcResult =
  | {
      ok: true
      connectionType: 'orca-server'
      runtime: EphemeralVmProvisionedRuntimeRecord
      environment: PublicKnownRuntimeEnvironment
      stderr: string
      warnings: EphemeralVmRecipeResultWarning[]
    }
  | {
      ok: true
      connectionType: 'ssh'
      runtime: EphemeralVmProvisionedRuntimeRecord
      sshTargetId: string
      /** The managed Orca server the host runs; its workspace lives there. */
      environmentId?: string
      expectedRefHead?: string
      stderr: string
      warnings: EphemeralVmRecipeResultWarning[]
    }
  | ({
      ok: false
      stderr: string
      stdout: string
      cleanupError?: string
    } & EphemeralVmFailure)

export type EphemeralVmProvisionIpcArgs = {
  repoId: string
  recipeId: string
  workspaceName?: string
  projectId?: string
  workspaceId?: string
  branch?: string
  ref?: string
  useRemoteDefaultRef?: boolean
  approvedVmRecipeHash?: string
  provisionId?: string
}

const activeProvisionControllers = new Map<string, AbortController>()
const provisionSlots = new PrioritySemaphore(3)

export function cancelEphemeralVmProvision(provisionId: string): { cancelled: boolean } {
  const controller = activeProvisionControllers.get(provisionId)
  if (!controller) {
    return { cancelled: false }
  }
  controller.abort()
  return { cancelled: true }
}

export async function handleEphemeralVmProvision(
  event: IpcMainInvokeEvent,
  args: EphemeralVmProvisionIpcArgs,
  store: Store,
  pluginService?:
    | PluginService
    | (() => PluginService | undefined | Promise<PluginService | undefined>)
): Promise<EphemeralVmProvisionIpcResult> {
  const repo = getRecipeRepo(store, args.repoId)
  if (!repo.ok) {
    return provisionFailure(repo.failure)
  }
  const controller = args.provisionId ? new AbortController() : null
  if (args.provisionId && controller) {
    activeProvisionControllers.set(args.provisionId, controller)
  }
  const sendProvisionEvent = (stream: 'stdout' | 'stderr', chunk: string): void => {
    if (!args.provisionId || event.sender.isDestroyed()) {
      return
    }
    event.sender.send('ephemeralVm:provisionEvent', {
      provisionId: args.provisionId,
      stream,
      chunk: redactEphemeralVmRecipeDiagnosticText(chunk)
    })
  }
  // Retain cancellation registration until every signal-consuming provisioning phase settles.
  let releaseProvisionSlot: (() => void) | undefined
  try {
    const resolvedPluginService =
      typeof pluginService === 'function' ? await pluginService() : pluginService
    const { recipe, contentHash } = await resolveRecipeForRepo(
      repo.repo.path,
      args.recipeId,
      await getApprovedPluginVmRecipes(resolvedPluginService)
    )
    if (!recipe) {
      return provisionFailure(ephemeralVmFailure('recipeNotFound', { recipeId: args.recipeId }))
    }
    if (args.approvedVmRecipeHash && args.approvedVmRecipeHash !== contentHash) {
      return provisionFailure({
        error: 'The VM recipe changed since approval. Retry to review the current recipe.'
      })
    }
    releaseProvisionSlot = await provisionSlots
      .acquire(0, controller?.signal)
      .catch(() => undefined)
    if (!releaseProvisionSlot || controller?.signal.aborted) {
      return provisionFailure(ephemeralVmFailure('provisionCancelled'))
    }
    let recipeRepoUrl = repo.repo.gitRemoteIdentity?.remoteUrl
    let sourceRef = args.ref
    let expectedRefHead: string | undefined
    if (recipe.checkoutMode === 'provisioned-root') {
      const source = args.useRemoteDefaultRef
        ? await resolveProvisionedRootRemoteDefault(store, repo.repo, controller?.signal)
        : await resolveProvisionedRootSource(store, repo.repo, args.ref, controller?.signal)
      if (controller?.signal.aborted) {
        return provisionFailure(ephemeralVmFailure('provisionCancelled'))
      }
      if (!source) {
        return provisionFailure(
          args.ref
            ? ephemeralVmFailure('startRefUnresolved', { ref: args.ref })
            : ephemeralVmFailure('defaultStartRefUnresolved')
        )
      }
      sourceRef = source.ref
      expectedRefHead = source.head
      recipeRepoUrl = source.remoteUrl ?? recipeRepoUrl
    }
    const repoUrl = getProvisionedRootRecipeRepoUrl(recipe.checkoutMode, recipeRepoUrl)
    const projectCtx = await resolveProjectRuntimeContext({
      store,
      repoId: repo.repo.id,
      projectId: args.projectId,
      principal: { kind: 'user-terminal' },
      stage: 'build',
      timeoutMs: 5_000
    })
    const userDataPath = app.getPath('userData')
    const result = await provisionEphemeralVmRuntime({
      userDataPath,
      repoPath: repo.repo.path,
      repoId: repo.repo.id,
      recipe,
      ...(Object.keys(projectCtx.env).length > 0 ? { extraEnv: projectCtx.env } : {}),
      projectId: args.projectId,
      workspaceId: args.workspaceId,
      workspaceName: args.workspaceName,
      ...(repoUrl ? { repoUrl } : {}),
      ...(args.branch ? { branch: args.branch } : {}),
      ...(sourceRef ? { ref: sourceRef } : {}),
      ...(expectedRefHead ? { expectedRefHead } : {}),
      ...(controller ? { signal: controller.signal } : {}),
      onStdout: (chunk) => sendProvisionEvent('stdout', chunk),
      onStderr: (chunk) => sendProvisionEvent('stderr', chunk)
    })
    const stderr = redactEphemeralVmRecipeDiagnosticText(result.start.stderr)
    if (!result.ok) {
      return {
        ok: false,
        error: result.start.error,
        ...pickEphemeralVmFailureCode(result.start),
        ...(result.recovery ? { cleanupError: cleanupRecoveryMessage(result.recovery) } : {}),
        stdout: redactEphemeralVmRecipeDiagnosticText(result.start.stdout),
        stderr
      }
    }
    const cleanupAfterProvision = async (
      failure: EphemeralVmFailure
    ): Promise<EphemeralVmProvisionIpcResult> => {
      let cleanupError: string | undefined
      try {
        const cleaned = await cleanupOwnedEphemeralVmRuntime(store, userDataPath, result.runtime.id)
        if (cleaned.status !== 'cleaned' || cleaned.cleanupStatus !== 'succeeded') {
          cleanupError = cleanupRecoveryMessage(cleaned)
        }
      } catch (error) {
        cleanupError = cleanupRecoveryMessage({
          id: result.runtime.id,
          cleanupLastError: errorMessage(error)
        })
      }
      const stdout = redactEphemeralVmRecipeDiagnosticText(result.start.stdout)
      return { ok: false, ...failure, cleanupError, stdout, stderr }
    }
    if (controller?.signal.aborted) {
      return await cleanupAfterProvision(ephemeralVmFailure('provisionCancelled'))
    }
    const connection = getEphemeralVmRecipeResultConnection(result.start.result)
    if (connection.type === 'ssh') {
      try {
        const ssh = await connectRuntimeOwnedSshTarget({
          runtimeId: result.runtime.id,
          connection
        })
        const runtime = requireEphemeralVmRecipeResult(
          updateEphemeralVmRuntimeStatus(userDataPath, result.runtime.id, {
            sshTargetId: ssh.targetId,
            runtimeEnvironmentId: ssh.environmentId
          })
        )
        if (controller?.signal.aborted) {
          return await cleanupAfterProvision(ephemeralVmFailure('provisionCancelled'))
        }
        return {
          ok: true,
          connectionType: 'ssh',
          runtime,
          sshTargetId: ssh.targetId,
          environmentId: ssh.environmentId,
          ...(expectedRefHead ? { expectedRefHead } : {}),
          stderr,
          warnings: getEphemeralVmRecipeResultWarnings(result.start.result)
        }
      } catch (error) {
        return await cleanupAfterProvision({ error: errorMessage(error) })
      }
    }

    let environment: Awaited<ReturnType<typeof addEnvironmentFromPairingCode>>
    try {
      environment = await addEnvironmentFromPairingCode(getRuntimeEnvironmentRegistryRoot(), {
        name: buildEphemeralEnvironmentName(repo.repo.displayName, result.runtime.id),
        pairingCode: connection.pairingCode,
        source: 'ephemeral-vm'
      })
    } catch (error) {
      return await cleanupAfterProvision({ error: errorMessage(error) })
    }
    const runtime = requireEphemeralVmRecipeResult(
      updateEphemeralVmRuntimeStatus(userDataPath, result.runtime.id, {
        runtimeEnvironmentId: environment.id
      })
    )
    if (controller?.signal.aborted) {
      return await cleanupAfterProvision(ephemeralVmFailure('provisionCancelled'))
    }
    return {
      ok: true,
      connectionType: 'orca-server',
      runtime,
      environment: redactRuntimeEnvironment(environment),
      stderr,
      warnings: getEphemeralVmRecipeResultWarnings(result.start.result)
    }
  } finally {
    releaseProvisionSlot?.()
    if (args.provisionId && activeProvisionControllers.get(args.provisionId) === controller) {
      activeProvisionControllers.delete(args.provisionId)
    }
  }
}

function cleanupRecoveryMessage(
  runtime: Pick<EphemeralVmRuntimeRecord, 'id' | 'cleanupLastError'>
): string {
  return redactEphemeralVmRecipeDiagnosticText(
    `${runtime.id}: ${runtime.cleanupLastError ?? 'VM destruction was not confirmed.'}`
  )
}

function buildEphemeralEnvironmentName(repoName: string, runtimeId: string): string {
  return `${repoName} VM ${runtimeId.slice(-8)}`
}

function provisionFailure(failure: EphemeralVmFailure): EphemeralVmProvisionIpcResult {
  return { ok: false, ...failure, stdout: '', stderr: '' }
}
