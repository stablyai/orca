import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import type { Store } from '../../persistence/loading-store/store'
import type { EphemeralVmRecipeDoctorResult } from '../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipes'
// Import the Node-only doctor directly so browser consumers of the barrel do not bundle fs/path.
import { doctorEphemeralVmRecipe } from '../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-doctor'
import { reconcileInterruptedEphemeralVmProvisionsOnStartup } from '../../ephemeral-vm/runtime-provisioning-persistence'
import {
  getRecipeRepo,
  listRecipeCatalog,
  listRecipes,
  type EphemeralVmRecipeCatalogEntry
} from './ephemeral-vm-recipe-context'
import { registerEphemeralVmRuntimeHandlers } from './ephemeral-vm-runtime-handlers'
import type { PluginService } from '../../plugins/plugin-service'
import { getApprovedPluginVmRecipes } from '../../plugins/contributions/plugin-approved-vm-recipes'
import type { IpcHandleRegistrar } from '../lazy-ipc-group'
import {
  cancelEphemeralVmProvision,
  handleEphemeralVmProvision,
  type EphemeralVmProvisionIpcArgs,
  type EphemeralVmProvisionIpcResult
} from './ephemeral-vm-provision-handler'

export function registerEphemeralVmHandlers(
  store: Store,
  ipc: IpcHandleRegistrar,
  pluginService?:
    | PluginService
    | (() => PluginService | undefined | Promise<PluginService | undefined>),
  options?: { skipStartupReconcile?: boolean }
): void {
  const resolvePluginService = async (): Promise<PluginService | undefined> =>
    typeof pluginService === 'function' ? await pluginService() : pluginService
  registerEphemeralVmRuntimeHandlers(store, ipc)
  if (!options?.skipStartupReconcile) {
    reconcileInterruptedEphemeralVmProvisionsOnStartup(getAppEnvironment().getPath('userData'))
  }

  ipc.handle('ephemeralVm:listRecipes', async (_event, args: { repoId: string }) => {
    return listRecipes(
      store,
      args.repoId,
      await getApprovedPluginVmRecipes(await resolvePluginService())
    )
  })

  ipc.handle(
    'ephemeralVm:listRecipeCatalog',
    async (): Promise<EphemeralVmRecipeCatalogEntry[]> => {
      return listRecipeCatalog(
        store,
        await getApprovedPluginVmRecipes(await resolvePluginService())
      )
    }
  )

  ipc.handle(
    'ephemeralVm:doctor',
    async (
      _event,
      args: { repoId: string; recipeId: string }
    ): Promise<EphemeralVmRecipeDoctorResult> => {
      const repo = getRecipeRepo(store, args.repoId)
      if (!repo.ok) {
        return repo.doctor(args.recipeId)
      }
      const pluginRecipes = await getApprovedPluginVmRecipes(await resolvePluginService())
      const listed = await listRecipes(store, args.repoId, pluginRecipes)
      return doctorEphemeralVmRecipe({
        repoPath: repo.repo.path,
        recipeId: args.recipeId,
        recipes: listed.recipes,
        diagnostics: listed.diagnostics,
        localExecutionSupported: true
      })
    }
  )

  ipc.handle(
    'ephemeralVm:provision',
    (event, args: EphemeralVmProvisionIpcArgs): Promise<EphemeralVmProvisionIpcResult> =>
      handleEphemeralVmProvision(event, args, store, resolvePluginService)
  )

  ipc.handle(
    'ephemeralVm:cancelProvision',
    (_event, args: { provisionId: string }): { cancelled: boolean } =>
      cancelEphemeralVmProvision(args.provisionId)
  )
}
