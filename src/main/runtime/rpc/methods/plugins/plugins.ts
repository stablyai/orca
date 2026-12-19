import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { notShared, defineMethod, type RpcContext } from '../../core'
import type { PluginFrameEntry } from '../../../../../shared/plugins/frames/plugin-frame-bridge'
import { listPluginsForClients } from '../../../../plugins/discovery/plugin-client-list'
import type { PluginHostListEntry } from '../../../../../shared/plugins/plugin-list-entry'
import type { PluginService } from '../../../../plugins/plugin-service'
import type { PluginConsentRequest } from '../../../../../shared/plugins/approval/plugin-consent-request'
import {
  PluginDevInspectParams,
  PluginDevLoadParams,
  PluginDevUnloadParams,
  PluginGetLogsParams,
  PluginInvokeCommandParams,
  PluginReadPanelEntryParams,
  PluginRestartParams,
  PluginRpcConsentParams,
  PluginSetEnabledParams,
  PluginSetSystemEnabledParams,
  PluginsPanelActionParams
} from '../../../../../shared/rpc-contract/plugins/plugins-params'
import {
  approvePluginFromCli,
  pluginCliApprovalRequest
} from '../../../../plugins/cli/plugin-cli-approval'
import { PluginApprovalRequiredError } from '../../../../../shared/plugins/approval/plugin-cli-approval'
import {
  loadPluginDevFolder,
  unloadPluginDevFolder
} from '../../../../plugins/development/plugin-dev-folders'

import {
  ensurePluginRuntimeForRpc,
  getPluginServiceForRpc,
  getPluginServiceWritesForRpc,
  listIdlePluginsForRpc,
  setPluginServiceForRpc,
  type PluginRuntimeLoaderOptions,
  runtimePanelOwner
} from './plugin-rpc-slots'
import { handleSetPluginSystemEnabledRpc } from './plugin-system-enabled-rpc'

export { setPluginServiceForRpc }

/** Expose desktop IPC's plugin consent/actions over serve/headless RPC through the same PluginService permission boundary. */

export function requirePluginService(): PluginService {
  const service = getPluginServiceForRpc()
  if (!service) {
    throw new Error('Plugin service is not available on this runtime')
  }
  return service
}

export async function requirePluginServiceReady(
  options?: PluginRuntimeLoaderOptions
): Promise<PluginService> {
  await ensurePluginRuntimeForRpc(options)
  return requirePluginService()
}

function requireConsentWrite(): (request: PluginConsentRequest) => Promise<void> {
  const applyConsent = getPluginServiceWritesForRpc()?.applyConsent
  if (!applyConsent) {
    throw new Error('Plugin consent is not available on this runtime')
  }
  return applyConsent
}

function requireDevPathsWrite(): (paths: string[]) => void {
  const setDevPluginPaths = getPluginServiceWritesForRpc()?.setDevPluginPaths
  if (!setDevPluginPaths) {
    throw new Error('Plugin development folders are not available on this runtime')
  }
  return setDevPluginPaths
}

async function listEntryForRpc(pluginKey: string | null): Promise<PluginHostListEntry | null> {
  return pluginKey === null
    ? null
    : ((await listPluginsForRpc()).find((entry) => entry.pluginKey === pluginKey) ?? null)
}

export async function listPluginsForRpc(): Promise<PluginHostListEntry[]> {
  const idle = await listIdlePluginsForRpc()
  if (idle !== null) {
    return idle
  }
  return listPluginsForClients(await requirePluginServiceReady())
}

function rpcPanelOwner(context: RpcContext): string {
  // Bind bearer sessions to individual paired connections, even for sibling sockets of one device.
  return runtimePanelOwner(context.connectionId ?? context.clientId ?? 'local')
}

function bindRpcPanelOwner(service: PluginService, context: RpcContext): string {
  const ownerKey = rpcPanelOwner(context)
  service.panels.bindOwnerSignal(ownerKey, context.signal)
  return ownerKey
}

export const PLUGIN_METHODS = [
  defineMethod({
    // Why the flag even for paired callers: an agent CLI reaches serve as a paired device too, so
    // no transport proves a person clicked; only the fingerprint from `approval_required` grants.
    name: 'plugins.consent',
    ...notShared('host-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: PluginRpcConsentParams,
    handler: async (params, context) => {
      const service = await requirePluginServiceReady()
      await service.whenReady()
      const applyConsent = requireConsentWrite()
      if (params.decision === 'keep-disabled') {
        await applyConsent({
          pluginKey: params.pluginKey,
          reviewedFingerprint: params.reviewedFingerprint ?? '',
          decision: 'keep-disabled'
        })
        return listPluginsForRpc()
      }
      const plugin = service.findValidPlugin(params.pluginKey)
      if (
        plugin &&
        params.reviewedFingerprint !== undefined &&
        params.reviewedFingerprint !== plugin.consentFingerprint
      ) {
        throw new PluginApprovalRequiredError(pluginCliApprovalRequest(plugin, 'enable'), true)
      }
      await approvePluginFromCli({
        service,
        applyConsent,
        pluginKey: params.pluginKey,
        approvalFingerprint: params.approvalFingerprint,
        action: 'enable',
        caller: context.caller
      })
      return listPluginsForRpc()
    }
  }),
  defineMethod({
    name: 'plugins.setEnabled',
    ...notShared('host-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: PluginSetEnabledParams,
    handler: async (params, context): Promise<RpcResultByMethod['plugins.setEnabled']> => {
      const service = await requirePluginServiceReady()
      await service.whenReady()
      const applyEnablement = getPluginServiceWritesForRpc()?.applyEnablement
      if (!applyEnablement) {
        throw new Error('Plugin enablement is not available on this runtime')
      }
      if (!params.enabled) {
        await applyEnablement(params.pluginKey, false)
        return listPluginsForRpc()
      }
      // Enabling grants whatever consent is missing, so it goes through the same approve flag.
      await approvePluginFromCli({
        service,
        applyConsent: requireConsentWrite(),
        pluginKey: params.pluginKey,
        approvalFingerprint: params.approvalFingerprint,
        action: 'enable',
        caller: context.caller
      })
      return listPluginsForRpc()
    }
  }),
  defineMethod({
    // Agent dev loop: same list Settings → Plugins edits; code stays inert without the approve flag.
    name: 'plugins.devLoad',
    ...notShared('host-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: PluginDevLoadParams,
    handler: async (params, context): Promise<RpcResultByMethod['plugins.devLoad']> => {
      const service = await requirePluginServiceReady()
      await service.whenReady()
      const result = await loadPluginDevFolder({
        service,
        writes: {
          setDevPluginPaths: requireDevPathsWrite(),
          applyConsent: requireConsentWrite()
        },
        path: params.path,
        approvalFingerprint: params.approvalFingerprint,
        caller: context.caller
      })
      return { ...result, plugin: await listEntryForRpc(result.pluginKey) }
    }
  }),
  defineMethod({
    name: 'plugins.devUnload',
    ...notShared('host-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: PluginDevUnloadParams,
    handler: async (params): Promise<RpcResultByMethod['plugins.devUnload']> => {
      const service = await requirePluginServiceReady()
      await service.whenReady()
      return unloadPluginDevFolder({
        service,
        writes: { setDevPluginPaths: requireDevPathsWrite() },
        target:
          params.pluginKey !== undefined
            ? { pluginKey: params.pluginKey }
            : { path: params.path ?? '' }
      })
    }
  }),
  defineMethod({
    // Settings → Plugins' switch for windowless hosts; it approves nothing, so only approved plugins run.
    name: 'plugins.setSystemEnabled',
    ...notShared('host-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: PluginSetSystemEnabledParams,
    handler: async (params): Promise<RpcResultByMethod['plugins.setSystemEnabled']> =>
      handleSetPluginSystemEnabledRpc({
        enabled: params.enabled,
        requireServiceReady: requirePluginServiceReady,
        listPlugins: listPluginsForRpc
      })
  }),
  defineMethod({
    name: 'plugins.devInspect',
    ...notShared('host-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: PluginDevInspectParams,
    handler: async (params): Promise<RpcResultByMethod['plugins.devInspect']> => {
      const service = await requirePluginServiceReady()
      await service.whenReady()
      const openFrameDevTools = getPluginServiceWritesForRpc()?.openFrameDevTools
      if (!openFrameDevTools) {
        throw new Error('Plugin frame DevTools are only available in the Orca desktop app')
      }
      return { pluginKey: params.pluginKey, opened: await openFrameDevTools(params.pluginKey) }
    }
  }),
  defineMethod({
    name: 'plugins.refresh',
    ...notShared('host-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (): Promise<RpcResultByMethod['plugins.refresh']> => {
      const service = await requirePluginServiceReady()
      await service.whenReady()
      await service.refresh()
      return listPluginsForRpc()
    }
  }),
  defineMethod({
    name: 'plugins.restart',
    ...notShared('host-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: PluginRestartParams,
    handler: async (params): Promise<RpcResultByMethod['plugins.restart']> => {
      const service = await requirePluginServiceReady()
      await service.whenReady()
      const plugin = service.findValidPlugin(params.pluginKey)
      if (!plugin) {
        throw new Error(`plugin ${params.pluginKey} is not installed or loaded`)
      }
      if (!plugin.manifest.main) {
        throw new Error(`plugin ${params.pluginKey} has no worker to restart`)
      }
      await service.restartPlugin(params.pluginKey)
      return { pluginKey: params.pluginKey, plugin: await listEntryForRpc(params.pluginKey) }
    }
  }),
  defineMethod({
    name: 'plugins.getLogs',
    ...notShared('host-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: PluginGetLogsParams,
    handler: async (params): Promise<RpcResultByMethod['plugins.getLogs']> => {
      const service = await requirePluginServiceReady()
      await service.whenReady()
      // Why `cursor` even without `after`: `orca plugin dev watch` takes a baseline, then follows.
      const { lines, cursor } = service.getLogsSince(params.pluginKey, params.after)
      return { pluginKey: params.pluginKey, lines, cursor } satisfies Required<
        RpcResultByMethod['plugins.getLogs']
      >
    }
  }),
  defineMethod({
    // Enforce panel capabilities here too because headless clients relay bridge calls over RPC.
    name: 'plugins.panelAction',
    ...notShared('host-admin'),
    // A phone acts only through the panel session it opened, on the desktop it relays through.
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    // Apply raw admission before strict parsing so malformed/oversize traffic still consumes panel budget.
    params: PluginsPanelActionParams,
    handler: async (params, context) => {
      const service = await requirePluginServiceReady()
      await service.whenReady()
      return {
        outcome: await service.panels.execute(bindRpcPanelOwner(service, context), params)
      }
    }
  }),
  defineMethod({
    name: 'plugins.readPanelEntry',
    ...notShared('workspace'),
    // A phone opens only panels whose manifest set `mobile: true` (plugin-panel-controller).
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: PluginReadPanelEntryParams,
    handler: async (params, context): Promise<PluginFrameEntry | null> => {
      const service = await requirePluginServiceReady()
      await service.whenReady()
      const ownerKey = bindRpcPanelOwner(service, context)
      const entry = await service.panels.open(
        ownerKey,
        params.pluginKey,
        params.panelId,
        undefined,
        { mobile: context.callerScope?.kind === 'mobile' }
      )
      if (context.signal?.aborted) {
        service.panels.revokeOwner(ownerKey)
        return null
      }
      return entry
    }
  }),
  defineMethod({
    name: 'plugins.invokeCommand',
    ...notShared('host-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: PluginInvokeCommandParams,
    handler: async (params) => {
      const service = await requirePluginServiceReady()
      await service.whenReady()
      return service.invokeCommand(params.pluginKey, params.commandId, params.args)
    }
  })
]
