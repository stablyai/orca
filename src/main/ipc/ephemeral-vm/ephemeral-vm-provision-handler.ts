import { app, type IpcMainInvokeEvent } from 'electron'
import type { Store } from '../../persistence/loading-store/store'
import {
  getEphemeralVmRecipeResultWarnings,
  type EphemeralVmRecipeResultWarning
} from '../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-diagnostics'
import { redactEphemeralVmRecipeDiagnosticText } from '../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-diagnostic-redaction'
import { getProvisionedRootRecipeRepoUrl } from '../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-repo-url'
import type { EphemeralVmProvisionedRuntimeRecord } from '../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import type { PublicKnownRuntimeEnvironment } from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import { cleanupOwnedEphemeralVmRuntime } from '../../ephemeral-vm/owned-runtime-cleanup'
import { registerProvisionedVmConnection } from '../../ephemeral-vm/runtime-connection-registration'
import { provisionEphemeralVmRuntime } from '../../ephemeral-vm/runtime-service'
import { getRecipeRepo } from './ephemeral-vm-recipe-context'
import type { PluginService } from '../../plugins/plugin-service'
import {
  resolveApprovedWorkspaceRecipe,
  WorkspaceRecipeApprovalError
} from '../../ephemeral-vm/provider-workspace-recipe'
import { resolveProvisionedRootSource } from '../../ephemeral-vm/provisioned-root-source'
import { resolveProjectRuntimeContext } from '../../runtime/project-context/project-runtime-context-resolver'
import {
  ephemeralVmFailure,
  pickEphemeralVmFailureCode,
  type EphemeralVmFailure
} from '../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-failure-copy'
import type { OrcaVmRecipe } from '../../../shared/workspace-setup/orca-yaml-hook-types'
import type { Repo } from '../../../shared/repository/repo-types'
import { errorMessage } from '../../../shared/errors/error-message'
import { isRecipeEnvNamePassed } from '../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-env'

type ProvisionedVmConnection =
  | {
      connectionType: 'orca-server'
      environment: PublicKnownRuntimeEnvironment
    }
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
    } & ProvisionedVmConnection)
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
    const resolved = await resolveApprovedWorkspaceRecipe(store, repo.repo, args.recipeId, () =>
      typeof pluginService === 'function' ? pluginService() : pluginService
    )
    if (controller?.signal.aborted) {
      return provisionFailure(ephemeralVmFailure('provisionCancelled'))
    }
    return await provisionRecipeEnvironment({
      args,
      store,
      repo: repo.repo,
      recipe: resolved?.recipe ?? null,
      assertApproval: resolved?.assertApproval,
      userDataPath: app.getPath('userData'),
      signal: controller?.signal,
      sendProvisionEvent
    })
  } catch (error) {
    if (error instanceof WorkspaceRecipeApprovalError) {
      return provisionFailure({ error: error.message })
    }
    throw error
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
  assertApproval?: () => void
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
  input.assertApproval?.()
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
  const extraEnv = Object.fromEntries(
    Object.entries(projectCtx.env).filter(([name]) => isRecipeEnvNamePassed(name, recipe.passEnv))
  )
  const result = await provisionEphemeralVmRuntime({
    userDataPath,
    repoPath: repo.path,
    repoId: repo.id,
    recipe,
    assertApproval: input.assertApproval,
    extraEnv,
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
  try {
    const connected = await registerProvisionedVmConnection({
      userDataPath,
      runtime: result.runtime,
      repoName: repo.displayName,
      signal
    })
    signal?.throwIfAborted()
    return {
      ok: true,
      ...connected,
      ...(connected.connectionType === 'ssh' && expectedRefHead ? { expectedRefHead } : {}),
      stderr: redactEphemeralVmRecipeDiagnosticText(result.start.stderr),
      warnings: getEphemeralVmRecipeResultWarnings(result.start.result)
    }
  } catch (error) {
    if (!input.onRuntimeRecorded) {
      await cleanupOwnedEphemeralVmRuntime(store, userDataPath, result.runtime.id, {
        workspaceId: result.runtime.workspaceId ?? null
      }).catch(() => undefined)
    }
    return {
      ok: false,
      ...(signal?.aborted
        ? ephemeralVmFailure('provisionCancelled')
        : {
            error: redactEphemeralVmRecipeDiagnosticText(errorMessage(error))
          }),
      stdout: redactEphemeralVmRecipeDiagnosticText(result.start.stdout),
      stderr: redactEphemeralVmRecipeDiagnosticText(result.start.stderr)
    }
  }
}

function provisionFailure(failure: EphemeralVmFailure): EphemeralVmProvisionIpcResult {
  return { ok: false, ...failure, stdout: '', stderr: '' }
}
