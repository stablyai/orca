import { z } from 'zod'
import {
  isRepoOnCatalogHost,
  toRuntimeExecutionHostId
} from '../../shared/execution-host/execution-host'
import { getProjectHostSetupForRepo } from '../../shared/project/host-setup/project-host-setup-lookup'
import {
  getProjectIdentityKey,
  isRepoKeyedProjectId
} from '../../shared/project/host-setup/project-host-setup-projection'
import {
  getEphemeralVmRecipeResultCheckoutMode,
  getEphemeralVmRecipeResultProjectRoot
} from '../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipes'
import { redactEphemeralVmRecipeDiagnosticText } from '../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-diagnostic-redaction'
import { listEphemeralVmRuntimesCachedAsync } from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store-async'
import {
  PROJECT_HOST_SETUP_RUNTIME_CAPABILITY,
  WORKTREE_PROVISIONED_ROOT_RUNTIME_CAPABILITY
} from '../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { isFolderRepo } from '../../shared/repository/repo-kind'
import type { Repo } from '../../shared/repository/repo-types'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import {
  formatWorkspaceProviderTarget,
  type ProviderWorktreeCreateResult
} from '../../shared/worktree/creation/workspace-provider-target'
import { resolveLocalGitUsername } from '../git/repositories/git-username'
import { provisionRecipeEnvironment } from '../ipc/ephemeral-vm/ephemeral-vm-provision-handler'
import { getRuntimeEnvironmentRegistryRoot } from '../ipc/runtime-environments/catalog/runtime-environment-registry-root'
import { callRuntimeEnvironment } from '../ipc/runtime-environments/requests/runtime-environment-transport-routing'
import { sanitizeWorktreeName } from '../ipc/worktrees/paths/worktree-logic'
import type { Store } from '../persistence/loading-store/store'
import type { PluginService } from '../plugins/plugin-service'
import { InvalidArgumentError } from '../runtime/rpc/core'
import { resolveCreateBranchName } from '../runtime/workspaces/creation/runtime-worktree-create-git'
import type { ProviderWorkspaceCreateParams } from '../runtime/workspaces/workspace-metadata'
import { loadHooksAsync } from '../workspace-hooks/hooks'
import { getLocalProjectGitExecOptions } from '../workspaces/execution-host/project-runtime-git-options'
import { cleanupOwnedEphemeralVmRuntime } from './owned-runtime-cleanup'
import { attachEphemeralVmRuntimeToWorkspace } from './runtime-attachment'
import { ProviderWorkspaceCreateError } from './provider-workspace-create-error'

const ENVIRONMENT_STEP_TIMEOUT_MS = 10 * 60_000
const RegisteredProject = lazyZodSchema(() =>
  z.object({ result: z.object({ repo: z.object({ id: z.string() }) }) })
)
const CreatedWorktree = lazyZodSchema(() => z.object({ worktree: z.object({ id: z.string() }) }))
const EnvironmentStatus = lazyZodSchema(() =>
  z.object({ runtimeId: z.string(), capabilities: z.array(z.string()) })
)

export async function createProviderWorkspace(input: {
  store: Store
  userDataPath: string
  repo: Repo
  params: ProviderWorkspaceCreateParams
  getPluginService: () => Promise<PluginService | null>
  signal?: AbortSignal
}): Promise<ProviderWorktreeCreateResult> {
  const { store, userDataPath, repo, params, signal } = input
  if (isFolderRepo(repo) || !isRepoOnCatalogHost(repo)) {
    throw new InvalidArgumentError('--on with a provider requires a local Git repository.')
  }
  const identity = getProjectIdentityKey(repo)
  const projectId = identity.startsWith('github:')
    ? identity
    : getProjectHostSetupForRepo(store.getProjectHostSetups(), repo).projectId
  if (!projectId || isRepoKeyedProjectId(projectId)) {
    throw new InvalidArgumentError(
      'Provider workspaces require a project with a network Git remote.'
    )
  }
  const { target } = params
  const spelledTarget = formatWorkspaceProviderTarget(target)
  const repoRecipes = (await loadHooksAsync(repo.path))?.environmentRecipes ?? []
  let recipe = repoRecipes.find((entry) => entry.id === target.id)
  if (target.kind === 'plugin') {
    if (recipe) {
      throw new InvalidArgumentError(
        `${spelledTarget} is shadowed by recipe:${target.id} in this repository.`
      )
    }
    const plugins = await input.getPluginService()
    await plugins?.whenReady()
    recipe = plugins?.contentPacks.vmRecipes
      .list()
      .find(
        (entry) => entry.pluginKey === target.pluginKey && entry.recipe.id === target.id
      )?.recipe
  }
  if (!recipe) {
    throw new InvalidArgumentError(
      `No available provider ${spelledTarget} for ${repo.displayName}.`
    )
  }

  const checkoutMode = recipe.checkoutMode ?? 'orca-worktree'
  const settings = store.getSettings()
  const branch =
    checkoutMode === 'provisioned-root'
      ? await resolveCreateBranchName(
          repo.path,
          params.branchNameOverride,
          sanitizeWorktreeName(params.name),
          settings,
          !params.branchNameOverride && settings.branchPrefix === 'git-username'
            ? await resolveLocalGitUsername(repo.path)
            : null,
          getLocalProjectGitExecOptions(store, repo)
        )
      : undefined
  const { name, baseBranch, branchNameOverride, createdWithAgent } = params
  let provisionId: string | undefined
  let runtimeId: string | undefined
  let phase = 'running-create'
  try {
    signal?.throwIfAborted()
    const provisioned = await provisionRecipeEnvironment({
      args: {
        repoId: repo.id,
        recipeId: recipe.id,
        projectId,
        workspaceName: name,
        branch,
        ref: baseBranch
      },
      recipe,
      store,
      repo,
      userDataPath,
      signal,
      onProvisionStarted: (id) => {
        provisionId = id
      },
      onRuntimeRecorded: (id) => {
        runtimeId = id
        phase = 'connecting-host'
      }
    })
    if (!provisioned.ok) {
      throw new ProviderWorkspaceCreateError(provisioned.error, {
        providerCode: provisioned.errorCode,
        providerParams: provisioned.errorParams
      })
    }
    const recordedId = provisioned.runtime.id
    const environmentId =
      provisioned.connectionType === 'ssh' ? provisioned.environmentId : provisioned.environment.id
    if (
      !environmentId ||
      (checkoutMode === 'provisioned-root' && provisioned.connectionType !== 'ssh')
    ) {
      throw new Error(
        'The provider must connect to an Orca host; provisioned roots require managed SSH.'
      )
    }
    if (getEphemeralVmRecipeResultCheckoutMode(provisioned.runtime.recipeResult) !== checkoutMode) {
      throw new Error('The provider returned a different checkout mode.')
    }
    let expectedEnvironmentRuntimeId: string | undefined
    const call = async (method: string, payload?: unknown): Promise<unknown> => {
      signal?.throwIfAborted()
      const reply = await callRuntimeEnvironment(
        getRuntimeEnvironmentRegistryRoot(),
        `id:${environmentId}`,
        method,
        payload,
        ENVIRONMENT_STEP_TIMEOUT_MS,
        undefined,
        undefined,
        { signal, expectedEnvironmentRuntimeId }
      )
      if (!reply.ok) {
        throw new Error(reply.error.message)
      }
      return reply.result
    }
    phase = 'checking-host'
    const status = EnvironmentStatus.parse(await call('status.get'))
    expectedEnvironmentRuntimeId = status.runtimeId
    if (
      !status.capabilities.includes(PROJECT_HOST_SETUP_RUNTIME_CAPABILITY) ||
      (checkoutMode === 'provisioned-root' &&
        !status.capabilities.includes(WORKTREE_PROVISIONED_ROOT_RUNTIME_CAPABILITY))
    ) {
      throw new Error('Update Orca on the new environment before creating this workspace.')
    }
    const projectRoot = getEphemeralVmRecipeResultProjectRoot(provisioned.runtime.recipeResult)
    phase = 'registering-project'
    const { result: registered } = RegisteredProject.parse(
      await call('projectHostSetup.setupExistingFolder', {
        projectId,
        hostId: 'local',
        path: projectRoot,
        kind: 'git',
        setupMethod: 'imported-existing-folder'
      })
    )
    const create = {
      repo: `id:${registered.repo.id}`,
      name,
      displayName: name,
      displayNameKind: 'user',
      baseBranch,
      branchNameOverride,
      createdWithAgent
    }
    phase = 'creating-workspace'
    let result: unknown
    if (checkoutMode === 'provisioned-root') {
      if (!branch || provisioned.connectionType !== 'ssh' || !provisioned.expectedRefHead) {
        throw new Error('The provisioned-root recipe is missing the expected start commit.')
      }
      result = await call('worktree.adoptProvisionedRoot', {
        ...create,
        branchNameOverride: branch,
        expectedPath: projectRoot,
        expectedRefHead: provisioned.expectedRefHead
      })
    } else {
      result = await call('worktree.create', {
        ...create,
        noParent: true,
        cliProvenanceRequest: {}
      })
    }
    const { worktree } = CreatedWorktree.parse(result)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this is the runtime's create/adopt reply; the identity needed to attach was validated above.
    const created = result as Omit<ProviderWorktreeCreateResult, 'host' | 'schemaVersion'>
    phase = 'attaching-workspace'
    await attachEphemeralVmRuntimeToWorkspace({
      userDataPath,
      runtimeId: recordedId,
      workspaceId: worktree.id
    })
    const hostId = toRuntimeExecutionHostId(environmentId)
    return {
      ...created,
      schemaVersion: 1,
      worktree: { ...created.worktree, hostId, runtimeOwnerEnvironmentId: environmentId },
      lineage: created.lineage ?? null,
      warnings: created.warnings ?? [],
      host: {
        id: hostId,
        origin: { target: spelledTarget, runtimeId: recordedId },
        lifecycle: 'per-workspace',
        state: 'running',
        checkoutMode
      },
      ...(provisioned.warnings.length
        ? { hostWarnings: provisioned.warnings.map(({ message }) => message) }
        : {})
    }
  } catch (error) {
    const message = redactEphemeralVmRecipeDiagnosticText(
      error instanceof Error ? error.message : String(error)
    )
    const data = error instanceof ProviderWorkspaceCreateError ? error.data : {}
    if (!runtimeId) {
      const possiblyRunning =
        provisionId &&
        (await listEphemeralVmRuntimesCachedAsync(userDataPath)).some(
          ({ id }) => id === provisionId
        )
      throw new ProviderWorkspaceCreateError(
        possiblyRunning
          ? `${message} Check environment ${provisionId} in Cloud VMs before retrying.`
          : message,
        {
          ...data,
          phase,
          target: spelledTarget,
          ...(possiblyRunning ? { host: { runtimeId: provisionId, state: 'unknown' } } : {})
        }
      )
    }
    const cleaned = await cleanupOwnedEphemeralVmRuntime(store, userDataPath, runtimeId).catch(
      () => null
    )
    const state =
      cleaned?.status !== 'cleaned'
        ? 'destroy-failed'
        : cleaned.cleanupStatus === 'disabled'
          ? 'left-running'
          : 'destroyed'
    const outcome =
      state === 'destroyed'
        ? 'Orca destroyed the environment.'
        : state === 'left-running'
          ? `The provider has no destroy command; environment ${runtimeId} was left running.`
          : `Environment ${runtimeId} may still be running; check Cloud VMs in Orca.`
    throw new ProviderWorkspaceCreateError(`${message} ${outcome}`, {
      ...data,
      phase,
      target: spelledTarget,
      host: { runtimeId, state }
    })
  }
}
