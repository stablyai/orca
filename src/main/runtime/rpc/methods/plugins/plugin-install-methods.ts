import { hostname } from 'node:os'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { defineMethod, type RpcContext } from '../../core'
import {
  PluginCatalogAddParams,
  PluginCatalogRemoveParams,
  PluginInstallParams,
  PluginUninstallParams,
  PluginUpdateParams
} from '../../../../../shared/rpc-contract/plugins/plugins-params'
import {
  PLUGIN_NOT_FOUND_CODE,
  PluginCliError
} from '../../../../../shared/plugins/approval/plugin-cli-approval'
import type { PluginHostListEntry } from '../../../../../shared/plugins/plugin-list-entry'
import { listPluginsForClients } from '../../../../plugins/discovery/plugin-client-list'
import type { PluginService } from '../../../../plugins/plugin-service'
import {
  installPluginFromCli,
  type PluginCliInstallDeps
} from '../../../../plugins/cli/plugin-cli-install'
import {
  updateAllApprovalError,
  updateAllPluginsFromCli,
  updatePluginFromCli
} from '../../../../plugins/cli/plugin-cli-update'
import {
  addPluginCatalogFromCli,
  listPluginCatalogsFromCli,
  removePluginCatalogFromCli
} from '../../../../plugins/cli/plugin-cli-catalogs'
import { uninstallInstalledPlugin } from '../../../../plugins/installation/plugin-uninstall'
import { assertPluginSystemEnabled } from '../../../../plugins/development/plugin-dev-folders'

import type { PluginCliCatalogs } from '../../../../plugins/cli/plugin-cli-catalog-candidates'
import {
  ensurePluginRuntimeForRpc,
  getPluginInstallServicesForRpc,
  setPluginInstallServicesForRpc,
  type PluginInstallRpcServices
} from './plugin-rpc-slots'

export { setPluginInstallServicesForRpc, type PluginInstallRpcServices }

type ResolvedPluginInstallRpcServices = Omit<PluginInstallRpcServices, 'catalogs'> & {
  catalogs: PluginCliCatalogs
}

async function requireInstallServices(): Promise<ResolvedPluginInstallRpcServices> {
  await ensurePluginRuntimeForRpc()
  const services = getPluginInstallServicesForRpc()
  if (!services) {
    throw new Error('Plugin installs are not available on this runtime')
  }
  const [, catalogs] = await Promise.all([
    services.pluginService.whenReady(),
    typeof services.catalogs === 'function' ? services.catalogs() : services.catalogs
  ])
  return { ...services, catalogs }
}

function installDeps(
  services: ResolvedPluginInstallRpcServices,
  context: RpcContext
): PluginCliInstallDeps {
  return {
    service: services.pluginService,
    catalogs: services.catalogs,
    applyConsent: services.applyConsent,
    // Why the hostname: a credential fix must happen on the machine whose Git ran.
    executionHost: `the Orca host (${hostname()})`,
    caller: context.caller
  }
}

async function listEntry(
  service: PluginService,
  pluginKey: string
): Promise<PluginHostListEntry | null> {
  return (
    (await listPluginsForClients(service)).find((entry) => entry.pluginKey === pluginKey) ?? null
  )
}

export const PLUGIN_INSTALL_METHODS = [
  defineMethod({
    // Git runs on this host with its own credentials and no prompts; code needs the approve flag.
    name: 'plugins.install',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: PluginInstallParams,
    handler: async (params, context): Promise<RpcResultByMethod['plugins.install']> => {
      const services = await requireInstallServices()
      const outcome = await installPluginFromCli(
        installDeps(services, context),
        params.source,
        params.approvalFingerprint
      )
      return { ...outcome, plugin: await listEntry(services.pluginService, outcome.pluginKey) }
    }
  }),
  defineMethod({
    name: 'plugins.update',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: PluginUpdateParams,
    handler: async (params, context): Promise<RpcResultByMethod['plugins.update']> => {
      const services = await requireInstallServices()
      const deps = installDeps(services, context)
      if (params.pluginKey === undefined) {
        const result = await updateAllPluginsFromCli(deps)
        const approval = updateAllApprovalError(result)
        if (approval) {
          throw approval
        }
        return result
      }
      return updatePluginFromCli(deps, params.pluginKey, params.approvalFingerprint)
    }
  }),
  defineMethod({
    name: 'plugins.uninstall',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: PluginUninstallParams,
    handler: async (params): Promise<RpcResultByMethod['plugins.uninstall']> => {
      const services = await requireInstallServices()
      assertPluginSystemEnabled(services.pluginService)
      const removed = await uninstallInstalledPlugin({
        pluginService: services.pluginService,
        store: services.store,
        afterRemove: services.afterUninstall,
        pluginKey: params.pluginKey
      })
      if (!removed) {
        throw new PluginCliError(
          PLUGIN_NOT_FOUND_CODE,
          `${params.pluginKey} is not an installed plugin that can be removed.`,
          {
            pluginKey: params.pluginKey,
            nextSteps: [
              'Plugins bundled with Orca cannot be removed; disable them with `orca plugin disable`.',
              'Remove a development folder with `orca plugin dev unload`.'
            ]
          }
        )
      }
      return { pluginKey: params.pluginKey, removed: true }
    }
  }),
  defineMethod({
    name: 'plugins.catalogList',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (): Promise<RpcResultByMethod['plugins.catalogList']> => {
      const services = await requireInstallServices()
      return listPluginCatalogsFromCli(catalogDeps(services))
    }
  }),
  defineMethod({
    name: 'plugins.catalogAdd',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: PluginCatalogAddParams,
    handler: async (params): Promise<RpcResultByMethod['plugins.catalogAdd']> => {
      const services = await requireInstallServices()
      return addPluginCatalogFromCli(catalogDeps(services), params)
    }
  }),
  defineMethod({
    name: 'plugins.catalogRemove',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: PluginCatalogRemoveParams,
    handler: async (params): Promise<RpcResultByMethod['plugins.catalogRemove']> => {
      const services = await requireInstallServices()
      return removePluginCatalogFromCli(catalogDeps(services), params.catalog)
    }
  })
]

function catalogDeps(services: ResolvedPluginInstallRpcServices) {
  return {
    catalogs: services.catalogs,
    host: { executionHost: `the Orca host (${hostname()})` },
    service: services.pluginService
  }
}
