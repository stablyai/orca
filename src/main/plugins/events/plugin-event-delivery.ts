import type { PluginEventName } from '../../../shared/plugins/contributions/plugin-event-contribution'
import type { PluginCapabilityKind } from '../../../shared/plugins/capabilities/plugin-capabilities'
import { pluginEventCapabilityGranted } from '../../../shared/plugins/contributions/plugin-event-contribution'
import { PLUGIN_EVENT_PAYLOAD_SCHEMAS } from '../../../shared/plugins/events/plugin-events'
import {
  isInvalidDiscoveredPlugin,
  type DiscoveredPlugin,
  type ValidDiscoveredPlugin
} from '../discovery/plugin-discovery'
import type { PluginWorkerHandle } from '../workers/parent-process/plugin-host-process-types'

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
}

// A host's stable worker factory owns the queues without retaining a disposed host.
const workerEventTails = new WeakMap<
  PluginEventDeliveryContext['ensureWorker'],
  Map<string, Promise<void>>
>()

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

/** Starts the worker if needed (activation on event), then hands it an already projected payload. */
export async function deliverPluginEventToWorker(
  plugin: ValidDiscoveredPlugin,
  event: PluginEventName,
  projectedPayload: unknown,
  context: Pick<PluginEventDeliveryContext, 'ensureWorker'>
): Promise<void> {
  let pending = workerEventTails.get(context.ensureWorker)
  if (!pending) {
    pending = new Map()
    workerEventTails.set(context.ensureWorker, pending)
  }
  const delivery = (pending.get(plugin.pluginKey) ?? Promise.resolve())
    .catch(() => undefined)
    .then(async () => {
      const handle = await context.ensureWorker(plugin)
      handle.deliverEvent(event, projectedPayload)
    })
  pending.set(plugin.pluginKey, delivery)
  try {
    await delivery
  } finally {
    if (pending.get(plugin.pluginKey) === delivery) {
      pending.delete(plugin.pluginKey)
      if (pending.size === 0) {
        workerEventTails.delete(context.ensureWorker)
      }
    }
  }
}

/** Delivers only to plugins whose manifest subscribes and whose grant covers the event's domain. */
export function deliverPluginEvent(
  options: { event: PluginEventName; payload: unknown } & PluginEventDeliveryContext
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
    const logWarning = options.logWarning(plugin.pluginKey)
    void deliverPluginEventToWorker(plugin, options.event, projected.data, options).catch(
      (error) => {
        logWarning(
          `event ${options.event} dropped: ${error instanceof Error ? error.message : String(error)}`
        )
      }
    )
  }
}
