import type { PluginEventName } from '../../../shared/plugins/contributions/plugin-event-contribution'
import type { PluginCapabilityKind } from '../../../shared/plugins/capabilities/plugin-capabilities'
import { pluginEventCapabilityGranted } from '../../../shared/plugins/contributions/plugin-event-contribution'
import { PLUGIN_EVENT_PAYLOAD_SCHEMAS } from '../../../shared/plugins/events/plugin-events'
import { errorMessage } from '../../../shared/errors/error-message'
import {
  isInvalidDiscoveredPlugin,
  type DiscoveredPlugin,
  type ValidDiscoveredPlugin
} from '../discovery/plugin-discovery'
import type { PluginWorkerHandle } from '../workers/parent-process/plugin-host-process-types'
import { pluginGrantedEventPayload } from '#shared/plugins/events/plugin-granted-event-payload'
import type { PluginWorkspaceChangeFilter } from './plugin-workspace-change-filter'

/** Whether an approved worker subscribes to `event` (open panels are asked separately). */
export function pluginWorkersWantEvent(
  event: PluginEventName,
  plugins: readonly DiscoveredPlugin[],
  isRuntimeApproved: (plugin: ValidDiscoveredPlugin) => boolean
): boolean {
  return plugins.some(
    (plugin) =>
      !isInvalidDiscoveredPlugin(plugin) &&
      plugin.manifest.main !== undefined &&
      plugin.manifest.contributes.events.some((subscription) => subscription.on === event) &&
      isRuntimeApproved(plugin)
  )
}

export type PluginEventDeliveryContext = {
  plugins: () => readonly DiscoveredPlugin[]
  ensureWorker: (plugin: ValidDiscoveredPlugin) => Promise<PluginWorkerHandle>
  isRuntimeApproved: (plugin: ValidDiscoveredPlugin) => boolean
  grantedCapabilities: (pluginKey: string) => readonly PluginCapabilityKind[] | null
  logWarning: (pluginKey: string) => (line: string) => void
  /** Which workspace context each worker holds, so it hears only changes it can see. */
  workspaceChanges?: Pick<
    PluginWorkspaceChangeFilter,
    'admit' | 'sent' | 'latestSend' | 'undelivered'
  >
}

/** Why a plugin does not receive an event; the dev emit command reports it instead of skipping. */
export type PluginEventSkipReason =
  | 'invalid'
  | 'no-worker'
  | 'not-approved'
  | 'not-subscribed'
  | 'not-granted'

export function pluginEventSkipReason(
  plugin: DiscoveredPlugin,
  event: PluginEventName,
  context: Pick<PluginEventDeliveryContext, 'isRuntimeApproved' | 'grantedCapabilities'>
): PluginEventSkipReason | null {
  if (isInvalidDiscoveredPlugin(plugin)) {
    return 'invalid'
  }
  if (!plugin.manifest.main) {
    return 'no-worker'
  }
  if (!context.isRuntimeApproved(plugin)) {
    return 'not-approved'
  }
  if (!plugin.manifest.contributes.events.some((subscription) => subscription.on === event)) {
    return 'not-subscribed'
  }
  if (!pluginEventCapabilityGranted(event, context.grantedCapabilities(plugin.pluginKey))) {
    return 'not-granted'
  }
  return null
}

/** Starts the worker if needed (activation on event), then hands it an already projected payload,
 *  less the fields the plugin's grants do not cover. */
export async function deliverPluginEventToWorker(
  plugin: ValidDiscoveredPlugin,
  event: PluginEventName,
  projectedPayload: unknown,
  context: Pick<PluginEventDeliveryContext, 'ensureWorker' | 'grantedCapabilities'>
): Promise<void> {
  const handle = await context.ensureWorker(plugin)
  const granted = context.grantedCapabilities(plugin.pluginKey)
  handle.deliverEvent(event, pluginGrantedEventPayload(event, projectedPayload, granted))
}

/** Delivers only to plugins whose manifest subscribes and whose grant covers the event's domain. */
export function deliverPluginEvent(
  options: {
    event: PluginEventName
    payload: unknown
    /** For `workspace.changed`: the payload of the watcher's previous read, when there was one. */
    previous?: unknown
  } & PluginEventDeliveryContext
): void {
  // Why: payloads are bounded projections, so a malformed one never reaches a plugin.
  const projected = PLUGIN_EVENT_PAYLOAD_SCHEMAS[options.event].safeParse(options.payload)
  if (!projected.success) {
    return
  }
  for (const plugin of options.plugins()) {
    if (
      isInvalidDiscoveredPlugin(plugin) ||
      pluginEventSkipReason(plugin, options.event, options)
    ) {
      continue
    }
    // Why: checked before the worker starts, so an unchanged context never wakes one.
    let sendId: number | undefined
    if (options.event === 'workspace.changed' && options.workspaceChanges) {
      const granted = options.grantedCapabilities(plugin.pluginKey)
      const previous =
        options.previous === undefined
          ? undefined
          : pluginGrantedEventPayload(options.event, options.previous, granted)
      const seen = pluginGrantedEventPayload(options.event, projected.data, granted)
      if (!options.workspaceChanges.admit(plugin.pluginKey, seen, previous)) {
        continue
      }
      sendId = options.workspaceChanges.latestSend(plugin.pluginKey)
    }
    const logWarning = options.logWarning(plugin.pluginKey)
    void deliverPluginEventToWorker(plugin, options.event, projected.data, options).catch(
      (error) => {
        if (sendId !== undefined) {
          options.workspaceChanges?.undelivered(plugin.pluginKey, sendId)
        }
        logWarning(`event ${options.event} dropped: ${errorMessage(error)}`)
      }
    )
  }
}
