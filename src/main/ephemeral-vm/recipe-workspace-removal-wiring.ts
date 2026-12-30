import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { RECIPE_REMOVAL_REQUEST_TIMEOUT_MS } from '#shared/remote-runtime/ephemeral-vm-recipes/recipe-host-removal'
import { callRuntimeEnvironment } from '../runtime/environments/requests/runtime-environment-transport-routing'
import { getRuntimeEnvironmentRegistryRoot } from '../runtime/environments/catalog/runtime-environment-registry-root'
import { cleanupOwnedEphemeralVmRuntime } from './owned-runtime-cleanup'
import { listEphemeralVmRuntimesCachedAsync } from '#shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store-async'
import {
  describeRecipeWorkspaceEnvironmentsFromRuntimes,
  ownsRecipeWorkspaceRemoval,
  removeRecipeWorkspace
} from './workspace-removal'

/** Desktop-only: removing a recipe workspace from a phone or another client destroys its VM here. */
export function wireRecipeWorkspaceRemoval(
  runtime: OrcaRuntimeService,
  store: Store,
  userDataPath: () => string
): void {
  runtime.parts.workspaces.setRecipeWorkspaceRemoval({
    owns: (params) => ownsRecipeWorkspaceRemoval(userDataPath(), params),
    describe: async (hostId) =>
      describeRecipeWorkspaceEnvironmentsFromRuntimes(
        await listEphemeralVmRuntimesCachedAsync(userDataPath()),
        hostId
      ),
    remove: (params) =>
      runtime.parts.workspaces.removeRecipeWorkspaceVm(
        params.worktree.slice('id:'.length),
        params.hostId ?? '',
        {
          force: params.force === true,
          runHooks: params.runHooks === true,
          allowFailedArchiveHook: params.allowFailedArchiveHook === true,
          keepCompanionChanges: params.keepCompanionChanges === true
        },
        (orderDestroy) =>
          removeRecipeWorkspace(
            userDataPath(),
            params,
            {
              call: (environmentId, method, payload) =>
                callRuntimeEnvironment(
                  getRuntimeEnvironmentRegistryRoot(),
                  environmentId,
                  method,
                  payload,
                  RECIPE_REMOVAL_REQUEST_TIMEOUT_MS
                ),
              cleanup: (runtimeId) =>
                cleanupOwnedEphemeralVmRuntime(store, userDataPath(), runtimeId, {
                  afterWorkspaceDeletion: true
                })
            },
            orderDestroy
          )
      )
  })
}
