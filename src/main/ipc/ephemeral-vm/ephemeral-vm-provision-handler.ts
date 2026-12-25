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
import {
  connectRuntimeOwnedSshTarget,
  removeRuntimeOwnedSshTarget
} from '../../ephemeral-vm/runtime-ssh'
import { releaseEphemeralVmRuntimeEnvironments } from '../../ephemeral-vm/runtime-environment-release'
import { invalidateRuntimeEnvironmentTransport as invalidateTransport } from '../runtime-environments/runtime-environments'
import { retireRemovedRuntimeEnvironment } from '../runtime-environments/catalog/runtime-environment-removal-cleanup'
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

type ProvisionedConnection =
  | { connectionType: 'orca-server'; environment: PublicKnownRuntimeEnvironment }
  | {
      connectionType: 'ssh'
      sshTargetId: string
      /** The managed Orca server the host runs; its workspace lives there. */
      environmentId?: string
      expectedRefHead?: string
    }

export type EphemeralVmProvisionIpcResult =
  | ({
      ok: true
      runtime: EphemeralVmProvisionedRuntimeRecord
      stderr: string
      warnings: EphemeralVmRecipeResultWarning[]
    } & ProvisionedConnection)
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
  fromVmShortcut?: boolean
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
  const signal = controller?.signal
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
    const { recipe, contentHash } = await resolveRecipeForRepo(
      repo.repo.path,
      args.recipeId,
      args.fromVmShortcut
        ? []
        : await getApprovedPluginVmRecipes(
            typeof pluginService === 'function' ? await pluginService() : pluginService
          )
    )
    if (!recipe) {
      return provisionFailure(ephemeralVmFailure('recipeNotFound', { recipeId: args.recipeId }))
    }
    if (args.approvedVmRecipeHash && args.approvedVmRecipeHash !== contentHash) {
      return provisionFailure({
        error: 'The VM recipe changed since approval. Retry to review the current recipe.'
      })
    }
    if (args.fromVmShortcut && recipe.checkoutMode !== 'provisioned-root') {
      return provisionFailure({ error: 'VM shortcut requires a provisioned-root recipe.' })
    }
    releaseProvisionSlot = await provisionSlots.acquire(0, signal).catch(() => undefined)
    if (!releaseProvisionSlot || signal?.aborted) {
      return provisionFailure(ephemeralVmFailure('provisionCancelled'))
    }
    let recipeRepoUrl = repo.repo.gitRemoteIdentity?.remoteUrl
    let sourceRef = args.ref
    let expectedRefHead: string | undefined
    if (recipe.checkoutMode === 'provisioned-root') {
      const source = args.fromVmShortcut
        ? await resolveProvisionedRootRemoteDefault(store, repo.repo, signal)
        : await resolveProvisionedRootSource(store, repo.repo, args.ref, signal)
      if (signal?.aborted) {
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
    const registryRoot = getRuntimeEnvironmentRegistryRoot()
    const result = await provisionEphemeralVmRuntime({
      userDataPath,
      repoPath: repo.repo.path,
      repoId: repo.repo.id,
      recipe,
      fromVmShortcut: args.fromVmShortcut,
      extraEnv: projectCtx.env,
      projectId: args.projectId,
      workspaceId: args.workspaceId,
      workspaceName: args.workspaceName,
      ...(repoUrl ? { repoUrl } : {}),
      ...(args.branch ? { branch: args.branch } : {}),
      ...(sourceRef ? { ref: sourceRef } : {}),
      expectedRefHead,
      signal,
      onStdout: (chunk) => sendProvisionEvent('stdout', chunk),
      onStderr: (chunk) => sendProvisionEvent('stderr', chunk)
    })
    const diagnostics = {
      stdout: redactEphemeralVmRecipeDiagnosticText(result.start.stdout),
      stderr: redactEphemeralVmRecipeDiagnosticText(result.start.stderr)
    }
    if (!result.ok) {
      return {
        ok: false,
        error: result.start.error,
        ...pickEphemeralVmFailureCode(result.start),
        cleanupError: result.recovery && formatVmRecoveryError(result.recovery),
        ...diagnostics
      }
    }
    const registerVmConnection = async (id: string): Promise<EphemeralVmProvisionIpcResult> => {
      // The VM store cannot recover a connection it did not record.
      let uncommitted:
        | { runtimeEnvironmentId: string; sshTargetId?: string; pairingRevision?: number }
        | undefined
      try {
        signal?.throwIfAborted()
        const connection = getEphemeralVmRecipeResultConnection(result.start.result)
        const registered =
          connection.type === 'ssh'
            ? await connectRuntimeOwnedSshTarget({ runtimeId: id, connection })
            : await addEnvironmentFromPairingCode(registryRoot, {
                name: `${repo.repo.displayName} VM ${id.slice(-8)}`,
                pairingCode: connection.pairingCode,
                source: 'ephemeral-vm'
              })
        uncommitted =
          'targetId' in registered
            ? { runtimeEnvironmentId: registered.environmentId, sshTargetId: registered.targetId }
            : {
                runtimeEnvironmentId: registered.id,
                pairingRevision: registered.pairingRevision ?? registered.createdAt
              }
        const runtime = requireEphemeralVmRecipeResult(
          updateEphemeralVmRuntimeStatus(userDataPath, id, uncommitted)
        )
        uncommitted = undefined
        signal?.throwIfAborted()
        return {
          ok: true,
          runtime,
          stderr: diagnostics.stderr,
          warnings: getEphemeralVmRecipeResultWarnings(result.start.result),
          ...('targetId' in registered
            ? {
                connectionType: 'ssh' as const,
                sshTargetId: registered.targetId,
                environmentId: registered.environmentId,
                ...(expectedRefHead ? { expectedRefHead } : {})
              }
            : {
                connectionType: 'orca-server' as const,
                environment: redactRuntimeEnvironment(registered)
              })
        }
      } catch (error) {
        const cleanupErrors: string[] = []
        const recordCleanupError = (error: unknown) => void cleanupErrors.push(errorMessage(error))
        const cleaned = await cleanupOwnedEphemeralVmRuntime(store, userDataPath, id).catch(
          recordCleanupError
        )
        if (cleaned && (cleaned.status !== 'cleaned' || cleaned.cleanupStatus !== 'succeeded')) {
          cleanupErrors.push(cleaned.cleanupLastError ?? 'VM destruction was not confirmed.')
        }
        if (uncommitted) {
          const retire = (id: string) =>
            retireRemovedRuntimeEnvironment(id, invalidateTransport, store, userDataPath).catch(
              recordCleanupError
            )
          await releaseEphemeralVmRuntimeEnvironments(
            registryRoot,
            uncommitted,
            retire,
            uncommitted.pairingRevision
          ).catch(recordCleanupError)
          await removeRuntimeOwnedSshTarget(uncommitted.sshTargetId).catch(recordCleanupError)
        }
        return {
          ok: false,
          ...(signal?.aborted
            ? ephemeralVmFailure('provisionCancelled')
            : { error: errorMessage(error) }),
          cleanupError: cleanupErrors.length
            ? redactEphemeralVmRecipeDiagnosticText(`${id}: ${cleanupErrors.join('; ')}`)
            : undefined,
          ...diagnostics
        }
      }
    }
    return await registerVmConnection(result.runtime.id)
  } finally {
    releaseProvisionSlot?.()
    if (args.provisionId && activeProvisionControllers.get(args.provisionId) === controller) {
      activeProvisionControllers.delete(args.provisionId)
    }
  }
}

function formatVmRecoveryError(recovery: EphemeralVmRuntimeRecord): string {
  const detail = recovery.cleanupLastError ?? 'VM destruction was not confirmed.'
  return redactEphemeralVmRecipeDiagnosticText(
    `${recovery.id}: ${recovery.cleanupStatus === 'not_started' ? 'Check Cloud VMs for resources left by this attempt.' : detail}`
  )
}

function provisionFailure(failure: EphemeralVmFailure): EphemeralVmProvisionIpcResult {
  return { ok: false, ...failure, stdout: '', stderr: '' }
}
