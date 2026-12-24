import { app, type IpcMainInvokeEvent } from 'electron'
import type { Store } from '../../persistence/loading-store/store'
import { getEphemeralVmRecipeResultConnection } from '../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipes'
import {
  getEphemeralVmRecipeResultWarnings,
  type EphemeralVmRecipeResultWarning
} from '../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-diagnostics'
import { redactEphemeralVmRecipeDiagnosticText } from '../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-diagnostic-redaction'
import { getProvisionedRootRecipeRepoUrl } from '../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-repo-url'
import { writeEphemeralVmRuntimeStatus } from '../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store-mutations'
import {
  requireEphemeralVmRecipeResult,
  type EphemeralVmProvisionedRuntimeRecord
} from '../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import { addEnvironmentFromPairingCode } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import {
  redactRuntimeEnvironment,
  type PublicKnownRuntimeEnvironment
} from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  cleanupEphemeralVmRuntime,
  provisionEphemeralVmRuntime
} from '../../ephemeral-vm/runtime-service'
import { connectRuntimeOwnedSshTarget } from '../../ephemeral-vm/runtime-ssh'
import { getRecipeRepo, resolveRecipeForRepo } from './ephemeral-vm-recipe-context'
import type { PluginService } from '../../plugins/plugin-service'
import { getApprovedPluginVmRecipes } from '../../plugins/contributions/plugin-approved-vm-recipes'
import { resolveProvisionedRootSource } from '../../ephemeral-vm/provisioned-root-source'
import { resolveProjectRuntimeContext } from '../../runtime/project-context/project-runtime-context-resolver'
import { getRuntimeEnvironmentRegistryRoot } from '../runtime-environments/catalog/runtime-environment-registry-root'
import {
  ephemeralVmFailure,
  pickEphemeralVmFailureCode,
  type EphemeralVmFailure
} from '../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-failure-copy'
import type { OrcaVmRecipe } from '../../../shared/workspace-setup/orca-yaml-hook-types'
import type { Repo } from '../../../shared/repository/repo-types'
import { errorMessage } from '../../../shared/errors/error-message'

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
    } & EphemeralVmFailure)

export type EphemeralVmProvisionIpcArgs = {
  repoId: string
  recipeId: string
  workspaceName?: string
  projectId?: string
  workspaceId?: string
  branch?: string
  ref?: string
  provisionId?: string
}

const activeProvisionControllers = new Map<string, AbortController>()

export function cancelEphemeralVmProvision(provisionId: string): { cancelled: boolean } {
  const controller = activeProvisionControllers.get(provisionId)
  if (!controller) {
    return { cancelled: false }
  }
  controller.abort()
  activeProvisionControllers.delete(provisionId)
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
    if (!args.provisionId) {
      return
    }
    event.sender.send('ephemeralVm:provisionEvent', {
      provisionId: args.provisionId,
      stream,
      chunk: redactEphemeralVmRecipeDiagnosticText(chunk)
    })
  }
  try {
    const resolvedPluginService =
      typeof pluginService === 'function' ? await pluginService() : pluginService
    if (controller?.signal.aborted) {
      return provisionFailure(ephemeralVmFailure('provisionCancelled'))
    }
    const recipe = await resolveRecipeForRepo(
      repo.repo.path,
      args.recipeId,
      await getApprovedPluginVmRecipes(resolvedPluginService)
    )
    if (controller?.signal.aborted) {
      return provisionFailure(ephemeralVmFailure('provisionCancelled'))
    }
    return await provisionRecipeEnvironment({
      args,
      store,
      repo: repo.repo,
      recipe,
      userDataPath: app.getPath('userData'),
      signal: controller?.signal,
      sendProvisionEvent
    })
  } finally {
    if (args.provisionId) {
      activeProvisionControllers.delete(args.provisionId)
    }
  }
}

export async function provisionRecipeEnvironment(input: {
  args: EphemeralVmProvisionIpcArgs
  store: Store
  repo: Repo
  recipe: OrcaVmRecipe | null
  userDataPath: string
  signal?: AbortSignal
  sendProvisionEvent?: (stream: 'stdout' | 'stderr', chunk: string) => void
  onProvisionStarted?: (runtimeId: string) => void
  onRuntimeRecorded?: (runtimeId: string) => void
}): Promise<EphemeralVmProvisionIpcResult> {
  const { args, store, repo, recipe, userDataPath, signal, sendProvisionEvent } = input
  if (!recipe) {
    return provisionFailure(ephemeralVmFailure('recipeNotFound', { recipeId: args.recipeId }))
  }
  let recipeRepoUrl = repo.gitRemoteIdentity?.remoteUrl
  let sourceRef = args.ref
  let expectedRefHead: string | undefined
  if (recipe.checkoutMode === 'provisioned-root') {
    const source = await resolveProvisionedRootSource(store, repo, args.ref, signal)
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
    repoId: repo.id,
    projectId: args.projectId,
    principal: { kind: 'user-terminal' },
    stage: 'build',
    timeoutMs: 5_000
  })
  if (signal?.aborted) {
    return provisionFailure(ephemeralVmFailure('provisionCancelled'))
  }
  const result = await provisionEphemeralVmRuntime({
    userDataPath,
    repoPath: repo.path,
    repoId: repo.id,
    recipe,
    ...(Object.keys(projectCtx.env).length > 0 ? { extraEnv: projectCtx.env } : {}),
    projectId: args.projectId,
    workspaceId: args.workspaceId,
    workspaceName: args.workspaceName,
    ...(repoUrl ? { repoUrl } : {}),
    ...(args.branch ? { branch: args.branch } : {}),
    ...(sourceRef ? { ref: sourceRef } : {}),
    ...(expectedRefHead ? { expectedRefHead } : {}),
    ...(signal ? { signal } : {}),
    onProvisionStarted: input.onProvisionStarted,
    onStdout: (chunk) => sendProvisionEvent?.('stdout', chunk),
    onStderr: (chunk) => sendProvisionEvent?.('stderr', chunk)
  })
  if (!result.ok) {
    return {
      ok: false,
      error: result.start.error,
      ...pickEphemeralVmFailureCode(result.start),
      stdout: redactEphemeralVmRecipeDiagnosticText(result.start.stdout),
      stderr: redactEphemeralVmRecipeDiagnosticText(result.start.stderr)
    }
  }
  input.onRuntimeRecorded?.(result.runtime.id)
  const connection = getEphemeralVmRecipeResultConnection(result.start.result)
  try {
    const connected =
      connection.type === 'ssh'
        ? await connectRuntimeOwnedSshTarget({ runtimeId: result.runtime.id, connection }).then(
            (ssh) => ({
              connectionType: 'ssh' as const,
              sshTargetId: ssh.targetId,
              environmentId: ssh.environmentId,
              ...(expectedRefHead ? { expectedRefHead } : {})
            })
          )
        : await addEnvironmentFromPairingCode(getRuntimeEnvironmentRegistryRoot(), {
            name: buildEphemeralEnvironmentName(repo.displayName, result.runtime.id),
            pairingCode: connection.pairingCode,
            source: 'ephemeral-vm'
          }).then((environment) => ({
            connectionType: 'orca-server' as const,
            environment: redactRuntimeEnvironment(environment)
          }))
    const runtime = requireEphemeralVmRecipeResult(
      await writeEphemeralVmRuntimeStatus(
        userDataPath,
        result.runtime.id,
        connected.connectionType === 'ssh'
          ? {
              sshTargetId: connected.sshTargetId,
              runtimeEnvironmentId: connected.environmentId
            }
          : { runtimeEnvironmentId: connected.environment.id },
        { status: 'running' }
      )
    )
    return {
      ok: true,
      ...connected,
      runtime,
      stderr: redactEphemeralVmRecipeDiagnosticText(result.start.stderr),
      warnings: getEphemeralVmRecipeResultWarnings(result.start.result)
    }
  } catch (error) {
    if (!input.onRuntimeRecorded) {
      await cleanupEphemeralVmRuntime({
        userDataPath,
        repoPath: repo.path,
        recipe,
        runtimeId: result.runtime.id
      }).catch(() => undefined)
    }
    return {
      ok: false,
      error: errorMessage(error),
      stdout: redactEphemeralVmRecipeDiagnosticText(result.start.stdout),
      stderr: redactEphemeralVmRecipeDiagnosticText(result.start.stderr)
    }
  }
}

function buildEphemeralEnvironmentName(repoName: string, runtimeId: string): string {
  return `${repoName} VM ${runtimeId.slice(-8)}`
}

function provisionFailure(failure: EphemeralVmFailure): EphemeralVmProvisionIpcResult {
  return { ok: false, ...failure, stdout: '', stderr: '' }
}
