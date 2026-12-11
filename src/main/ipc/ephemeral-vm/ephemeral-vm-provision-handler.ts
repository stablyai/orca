import { app, type IpcMainInvokeEvent } from 'electron'
import type { Store } from '../../persistence/loading-store/store'
import { getEphemeralVmRecipeResultConnection } from '../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipes'
import {
  getEphemeralVmRecipeResultWarnings,
  type EphemeralVmRecipeResultWarning
} from '../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-diagnostics'
import { redactEphemeralVmRecipeDiagnosticText } from '../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-diagnostic-redaction'
import {
  getPinnedRecipeRepoUrl,
  getProvisionedRootRecipeRepoUrl
} from '../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-repo-url'
import { updateEphemeralVmRuntimeStatus } from '../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store'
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
import { getLocalProjectGitExecOptions } from '../../workspaces/execution-host/project-runtime-git-options'
import { resolveProjectRuntimeContext } from '../../runtime/project-context/project-runtime-context-resolver'
import { getRuntimeEnvironmentRegistryRoot } from '../runtime-environments/catalog/runtime-environment-registry-root'
import {
  ephemeralVmFailure,
  pickEphemeralVmFailureCode,
  type EphemeralVmFailure
} from '../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-failure-copy'

export type EphemeralVmProvisionIpcResult =
  | {
      ok: true
      connectionType: 'orca-server'
      runtime: EphemeralVmProvisionedRuntimeRecord
      environment: PublicKnownRuntimeEnvironment
      expectedRefHead?: string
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
  pinSourceRef?: boolean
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
  pluginService?: PluginService
): Promise<EphemeralVmProvisionIpcResult> {
  const repo = getRecipeRepo(store, args.repoId)
  if (!repo.ok) {
    return provisionFailure(repo.failure)
  }
  const recipe = resolveRecipeForRepo(
    repo.repo.path,
    args.recipeId,
    await getApprovedPluginVmRecipes(pluginService)
  )
  if (!recipe) {
    return provisionFailure(ephemeralVmFailure('recipeNotFound', { recipeId: args.recipeId }))
  }
  if (recipe.pinSourceRef === 'invalid') {
    return provisionFailure(ephemeralVmFailure('pinnedSourceInvalid'))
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
  // Retain cancellation registration until every signal-consuming provisioning phase settles.
  try {
    let recipeRepoUrl = repo.repo.gitRemoteIdentity?.remoteUrl
    let sourceRef = args.ref
    let expectedRefHead: string | undefined
    const pinSourceRef = recipe.checkoutMode !== 'provisioned-root' && recipe.pinSourceRef === true
    if (args.pinSourceRef !== undefined && args.pinSourceRef !== pinSourceRef) {
      return provisionFailure(ephemeralVmFailure('pinnedSourceChanged'))
    }
    if (recipe.checkoutMode === 'provisioned-root' || pinSourceRef) {
      const source = await resolveProvisionedRootSource(
        { ...getLocalProjectGitExecOptions(store, repo.repo), signal: controller?.signal },
        repo.repo.worktreeBaseRef,
        args.ref,
        pinSourceRef
      )
      if (controller?.signal.aborted) {
        return provisionFailure(ephemeralVmFailure('provisionCancelled'))
      }
      if (source && 'unsupportedFetchMapping' in source) {
        return provisionFailure(ephemeralVmFailure('pinnedSourceMappingUnsupported'))
      }
      if (pinSourceRef && !source) {
        return provisionFailure(ephemeralVmFailure('pinnedSourceUnresolved'))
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
      recipeRepoUrl = pinSourceRef ? source.remoteUrl : (source.remoteUrl ?? recipeRepoUrl)
    }
    const repoUrl = pinSourceRef
      ? getPinnedRecipeRepoUrl(recipeRepoUrl)
      : getProvisionedRootRecipeRepoUrl(recipe.checkoutMode, recipeRepoUrl)
    if (pinSourceRef && !repoUrl) {
      return provisionFailure(ephemeralVmFailure('pinnedSourceUnresolved'))
    }
    const projectCtx = await resolveProjectRuntimeContext({
      store,
      repoId: repo.repo.id,
      projectId: args.projectId,
      principal: { kind: 'user-terminal' },
      stage: 'build',
      timeoutMs: 5_000
    })
    const result = await provisionEphemeralVmRuntime({
      userDataPath: app.getPath('userData'),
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
    if (!result.ok) {
      return {
        ok: false,
        error: result.start.error,
        ...pickEphemeralVmFailureCode(result.start),
        stdout: redactEphemeralVmRecipeDiagnosticText(result.start.stdout),
        stderr: redactEphemeralVmRecipeDiagnosticText(result.start.stderr)
      }
    }
    const connection = getEphemeralVmRecipeResultConnection(result.start.result)
    if (connection.type === 'ssh') {
      try {
        const ssh = await connectRuntimeOwnedSshTarget({
          runtimeId: result.runtime.id,
          connection
        })
        const runtime = requireEphemeralVmRecipeResult(
          updateEphemeralVmRuntimeStatus(app.getPath('userData'), result.runtime.id, {
            sshTargetId: ssh.targetId,
            runtimeEnvironmentId: ssh.environmentId
          })
        )
        return {
          ok: true,
          connectionType: 'ssh',
          runtime,
          sshTargetId: ssh.targetId,
          environmentId: ssh.environmentId,
          ...(expectedRefHead ? { expectedRefHead } : {}),
          stderr: redactEphemeralVmRecipeDiagnosticText(result.start.stderr),
          warnings: getEphemeralVmRecipeResultWarnings(result.start.result)
        }
      } catch (error) {
        await cleanupEphemeralVmRuntime({
          userDataPath: app.getPath('userData'),
          repoPath: repo.repo.path,
          recipe,
          runtimeId: result.runtime.id
        }).catch(() => undefined)
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
          stdout: redactEphemeralVmRecipeDiagnosticText(result.start.stdout),
          stderr: redactEphemeralVmRecipeDiagnosticText(result.start.stderr)
        }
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
      await cleanupEphemeralVmRuntime({
        userDataPath: app.getPath('userData'),
        repoPath: repo.repo.path,
        recipe,
        runtimeId: result.runtime.id
      }).catch(() => undefined)
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        stdout: redactEphemeralVmRecipeDiagnosticText(result.start.stdout),
        stderr: redactEphemeralVmRecipeDiagnosticText(result.start.stderr)
      }
    }
    const runtime = requireEphemeralVmRecipeResult(
      updateEphemeralVmRuntimeStatus(app.getPath('userData'), result.runtime.id, {
        runtimeEnvironmentId: environment.id
      })
    )
    return {
      ok: true,
      connectionType: 'orca-server',
      runtime,
      environment: redactRuntimeEnvironment(environment),
      ...(expectedRefHead ? { expectedRefHead } : {}),
      stderr: redactEphemeralVmRecipeDiagnosticText(result.start.stderr),
      warnings: getEphemeralVmRecipeResultWarnings(result.start.result)
    }
  } finally {
    if (args.provisionId) {
      activeProvisionControllers.delete(args.provisionId)
    }
  }
}

function buildEphemeralEnvironmentName(repoName: string, runtimeId: string): string {
  return `${repoName} VM ${runtimeId.slice(-8)}`
}

function provisionFailure(failure: EphemeralVmFailure): EphemeralVmProvisionIpcResult {
  return { ok: false, ...failure, stdout: '', stderr: '' }
}
