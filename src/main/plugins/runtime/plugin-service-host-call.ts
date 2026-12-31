import { capabilityKinds } from '../../../shared/plugins/capabilities/plugin-capabilities'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import type { PluginAuditLog } from '../logging/plugin-audit-log'
import type {
  executePluginHostCallRequest,
  PluginHostCallPolicy
} from '../workers/host-api/plugin-host-call-adapter'
import type {
  bindPluginHostServices,
  PluginRuntimeDelegate
} from '../workers/host-api/plugin-host-service-bindings'
import type { PluginDesktopFrameServices } from '../workers/host-api/plugin-host-method-bindings'
import {
  pluginHostCallRevoked,
  type PluginHostCallScope
} from '../workers/host-api/plugin-host-call-scope'
import type { PluginPanelCaller } from '../../../shared/plugins/workers/plugin-panel-bridge-protocol'
import type { PluginLinkClick } from '../../../shared/plugins/view/plugin-view-protocol'
import type { PluginPanelBridgeServices } from '../workers/host-api/plugin-host-panel-method-bindings'
import type { PluginPanelBridge } from '../panels/plugin-panel-bridge'
import { pluginStatusBarRevision } from '../status-bar/plugin-status-bar-state'
import type {
  PluginHostCallOutcome,
  PluginSurface
} from '../../../shared/plugins/frames/plugin-protocol'
import { getPluginHostRendererActions } from '../view/plugin-host-renderer-actions'
import { getPluginWslHosts } from '../workers/host-api/plugin-wsl-hosts'
import type { PluginWorkerSpawnSpec } from '../workers/worker-supervision/plugin-worker-startup'
import { isApprovedWorkerSpec } from '../workers/worker-admission/plugin-worker-reconciliation'
import type { PluginServiceOptions } from '../plugin-service-options'

type PluginHostCallRuntime = {
  executePluginHostCallRequest: typeof executePluginHostCallRequest
  bindPluginHostServices: typeof bindPluginHostServices
}

let hostCallRuntime: PluginHostCallRuntime | null = null
let hostCallRuntimePromise: Promise<PluginHostCallRuntime> | null = null

function loadPluginHostCallRuntime(): Promise<PluginHostCallRuntime> {
  if (hostCallRuntime) {
    return Promise.resolve(hostCallRuntime)
  }
  if (!hostCallRuntimePromise) {
    const pending = Promise.all([
      import('../workers/host-api/plugin-host-call-adapter'),
      import('../workers/host-api/plugin-host-service-bindings')
    ])
      .then(([adapter, bindings]) => {
        const loaded: PluginHostCallRuntime = {
          executePluginHostCallRequest: adapter.executePluginHostCallRequest,
          bindPluginHostServices: bindings.bindPluginHostServices
        }
        hostCallRuntime = loaded
        return loaded
      })
      .catch((error: unknown) => {
        if (hostCallRuntimePromise === pending) {
          hostCallRuntimePromise = null
        }
        throw error
      })
    hostCallRuntimePromise = pending
  }
  return hostCallRuntimePromise
}

/** Who made a call: the open panel (frames only), and its host window's WebContents for desktop
 *  IPC calls. */
export type PluginHostCaller = {
  webContentsId?: number
  panel?: PluginPanelCaller
  click?: PluginLinkClick
  /** Captured by the parent at spawn, never supplied by plugin code. */
  worker?: PluginWorkerSpawnSpec
  /** Aborts when a worker cancels the call or exits. */
  signal?: AbortSignal
}

type FindApprovedPlugin = (
  pluginKey: string,
  allowRefreshPause?: boolean
) => ValidDiscoveredPlugin | null

/** Admission snapshot plus a live re-check: same install, same manifest, still approved. */
function createPluginHostCallScope(
  admitted: ValidDiscoveredPlugin,
  findApprovedPlugin: FindApprovedPlugin,
  caller: PluginHostCaller | undefined,
  log?: (line: string) => void
): PluginHostCallScope {
  const manifestRevision = JSON.stringify(admitted.manifest)
  return {
    callerWebContentsId: caller?.webContentsId,
    click: caller?.click,
    signal: caller?.signal,
    log,
    panel: caller?.panel,
    pluginName: admitted.manifest.name,
    assertActive() {
      // A refresh in flight is not a revocation; disable, consent, kill list and removal are.
      const current = findApprovedPlugin(admitted.pluginKey, true)
      if (
        !current ||
        current.rootDir !== admitted.rootDir ||
        JSON.stringify(current.manifest) !== manifestRevision
      ) {
        throw pluginHostCallRevoked()
      }
    }
  }
}

export function resolvePluginServiceHostCallPolicy(input: {
  pluginKey: string
  caller: PluginHostCaller | undefined
  findApprovedPlugin: FindApprovedPlugin
  runtimeDelegate: PluginRuntimeDelegate | null
  pluginsDataDir: string
  desktop: PluginDesktopFrameServices | null | undefined
  panels: PluginPanelBridgeServices | null
  /** The service's desktop sinks; each is absent where this Orca has none. */
  sinks: Pick<PluginServiceOptions, 'statusBar' | 'panelBadges' | 'appearance' | 'editorTypography'>
  audit: PluginAuditLog
  log?: (pluginKey: string) => (line: string) => void
}): PluginHostCallPolicy {
  const plugin = input.findApprovedPlugin(input.pluginKey)
  const scope = plugin
    ? createPluginHostCallScope(
        plugin,
        input.findApprovedPlugin,
        input.caller,
        input.log?.(plugin.pluginKey)
      )
    : undefined
  const { panelBadges } = input.sinks
  return {
    grantedCapabilities: plugin ? capabilityKinds(plugin.manifest.capabilities) : null,
    allowProposed: plugin?.isDev === true,
    services:
      input.runtimeDelegate && hostCallRuntime
        ? hostCallRuntime.bindPluginHostServices({
            delegate: input.runtimeDelegate,
            pluginsDataDir: input.pluginsDataDir,
            desktop: input.desktop,
            panels: input.panels,
            renderer: scope ? getPluginHostRendererActions(input.pluginKey, scope) : null,
            wslHosts: getPluginWslHosts(),
            declaredSettings: plugin?.manifest.contributes.settings,
            statusBar: input.sinks.statusBar,
            setPanelBadge:
              plugin && panelBadges
                ? (id, badge) => {
                    // An old worker can still send calls during shutdown after refresh published a new install.
                    const worker = input.caller?.worker
                    if (
                      !worker ||
                      !isApprovedWorkerSpec(
                        worker,
                        input.findApprovedPlugin(plugin.pluginKey, true)
                      )
                    ) {
                      throw pluginHostCallRevoked()
                    }
                    if (!plugin.manifest.contributes.panels.some((panel) => panel.id === id)) {
                      return false
                    }
                    panelBadges.replace(
                      plugin.pluginKey,
                      pluginStatusBarRevision(plugin),
                      id,
                      badge
                    )
                    return true
                  }
                : undefined,
            appearance: input.sinks.appearance,
            editorTypography: input.sinks.editorTypography,
            declaredStatusBarItemIds: plugin?.manifest.contributes.statusBarItems.map(
              (item) => item.id
            ),
            statusBarRevision: plugin ? pluginStatusBarRevision(plugin) : undefined
          })
        : null,
    audit: input.audit,
    scope
  }
}

/** The bridge as host services: the request carries the calling panel. */
export function pluginPanelBridgeServices(
  bridge: Pick<PluginPanelBridge, 'request' | 'dataChanged'> & {
    subscribe(
      ...args: Parameters<PluginPanelBridge['subscribe']>
    ): ReturnType<PluginPanelBridge['subscribe']> | Promise<void>
  }
): PluginPanelBridgeServices {
  return {
    request: (pluginKey, request, caller) => bridge.request({ pluginKey, caller, ...request }),
    subscribe: (pluginKey, panelId, event) => bridge.subscribe(pluginKey, panelId, event),
    dataChanged: (pluginKey, area, key) => bridge.dataChanged(pluginKey, area, key)
  }
}

export type PluginServiceHostCall = (
  pluginKey: string,
  method: string,
  params: unknown,
  surface: PluginSurface,
  caller?: PluginHostCaller
) => Promise<PluginHostCallOutcome>

/** PluginService's one host-call entry: authenticate the request, then bind policy per call. */
export function createPluginServiceHostCall(
  policy: (pluginKey: string, caller: PluginHostCaller | undefined) => PluginHostCallPolicy
): PluginServiceHostCall {
  return async (pluginKey, method, params, surface, caller) => {
    const runtime = await loadPluginHostCallRuntime()
    return runtime.executePluginHostCallRequest({
      pluginKey,
      request: { method, params },
      surface,
      resolvePolicy: (boundPluginKey) => policy(boundPluginKey, caller)
    })
  }
}
