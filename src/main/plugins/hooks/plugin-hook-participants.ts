import type { PluginHookName } from '../../../shared/plugins/contributions/plugin-hook-contribution'
import {
  isInvalidDiscoveredPlugin,
  type ValidDiscoveredPlugin
} from '../discovery/plugin-discovery'
import type { PluginEventDeliveryContext } from '../events/plugin-event-delivery'
import {
  PluginHookParticipantGoneError,
  runPluginHookChain,
  type PluginHookChainOutcome
} from '../../../shared/plugins/workers/plugin-hook-chain'
import { setPluginHookRunner, type PluginHookRunner } from './plugin-hook-dispatch'
import type { PluginService } from '../plugin-service'
import { setAgentToolHookTerminalResolver } from '../../agent-hooks/tool-events/agent-tool-call-reader'
import type { PluginWorkerHandle } from '../workers/parent-process/plugin-host-process-types'
import { PLUGIN_WORKER_READY_TIMEOUT_MS } from '../../../shared/plugins/workers/plugin-host-protocol'
import { pluginApprovedRevision } from '../workers/worker-admission/plugin-resident-worker'

/** The event path's context (enabled, approved, not being removed; worker start; logs). */
export type PluginHookHostContext = Pick<
  PluginEventDeliveryContext,
  'plugins' | 'isRuntimeApproved' | 'ensureWorker' | 'logWarning'
> & { isEnabled: () => boolean }

/** Plugins Orca waits on for `event`: installed ones by key (stable on every platform), then
 *  development folders in the order they were added. */
export function pluginHookParticipants(
  event: PluginHookName,
  context: Pick<PluginHookHostContext, 'plugins' | 'isRuntimeApproved'>
): ValidDiscoveredPlugin[] {
  const listed = context
    .plugins()
    .filter(
      (plugin): plugin is ValidDiscoveredPlugin =>
        !isInvalidDiscoveredPlugin(plugin) &&
        plugin.manifest.main !== undefined &&
        plugin.manifest.contributes.hooks.some((hook) => hook.event === event) &&
        context.isRuntimeApproved(plugin)
    )
  const installed = listed
    .filter((plugin) => !plugin.isDev)
    .sort((a, b) => (a.pluginKey < b.pluginKey ? -1 : a.pluginKey > b.pluginKey ? 1 : 0))
  return [...installed, ...listed.filter((plugin) => plugin.isDev)]
}

function isSamePluginStillEnabled(
  plugin: ValidDiscoveredPlugin,
  context: Pick<PluginHookHostContext, 'plugins' | 'isRuntimeApproved' | 'isEnabled'>
): boolean {
  const current = context.plugins().find((candidate) => candidate.pluginKey === plugin.pluginKey)
  return (
    context.isEnabled() &&
    current !== undefined &&
    !isInvalidDiscoveredPlugin(current) &&
    pluginApprovedRevision(current) === pluginApprovedRevision(plugin) &&
    context.isRuntimeApproved(current)
  )
}

function assertSamePluginStillEnabled(
  plugin: ValidDiscoveredPlugin | undefined,
  context: Pick<PluginHookHostContext, 'plugins' | 'isRuntimeApproved' | 'isEnabled'>,
  message: string
): asserts plugin is ValidDiscoveredPlugin {
  if (!plugin || !isSamePluginStillEnabled(plugin, context)) {
    throw new PluginHookParticipantGoneError(message)
  }
}

export function createPluginHookRunner(context: PluginHookHostContext): PluginHookRunner {
  return {
    wants: (event) => context.isEnabled() && pluginHookParticipants(event, context).length > 0,
    run: (event, payload): Promise<PluginHookChainOutcome> => {
      const participants = new Map(
        pluginHookParticipants(event, context).map((plugin) => [plugin.pluginKey, plugin])
      )
      const workers = new Map<string, PluginWorkerHandle>()
      return runPluginHookChain({
        event,
        payload,
        participants: [...participants.keys()],
        start: async (pluginKey) => {
          const plugin = participants.get(pluginKey)
          // Why recheck: an earlier hook may have outlived this plugin's removal or disablement.
          assertSamePluginStillEnabled(plugin, context, 'the plugin is no longer enabled')
          try {
            workers.set(pluginKey, await context.ensureWorker(plugin))
          } catch (error) {
            assertSamePluginStillEnabled(plugin, context, 'the plugin is no longer enabled')
            throw error
          }
          assertSamePluginStillEnabled(plugin, context, 'the plugin is no longer enabled')
        },
        // Why the ready timeout: a start (normally done ahead by warming) is not handler time.
        startTimeoutMs: PLUGIN_WORKER_READY_TIMEOUT_MS,
        invoke: async (pluginKey, current, timeoutMs) => {
          const worker = workers.get(pluginKey)
          const plugin = participants.get(pluginKey)
          if (!worker || !plugin) {
            throw new Error('the worker is not running')
          }
          let decision: unknown
          try {
            decision = await worker.runHook(event, current, timeoutMs)
          } catch (error) {
            // Why: deactivating stops the worker; that rejection must not trigger onError: deny.
            assertSamePluginStillEnabled(
              plugin,
              context,
              'the plugin was disabled or changed while its hook ran'
            )
            throw error
          }
          // Why: a plugin disabled, removed or updated while it decided no longer speaks for Orca.
          assertSamePluginStillEnabled(
            plugin,
            context,
            'the plugin was disabled or changed while its hook ran'
          )
          return decision
        },
        log: (pluginKey, line) => context.logWarning(pluginKey)(line),
        now: () => performance.now(),
        failsClosed: (pluginKey) =>
          participants
            .get(pluginKey)
            ?.manifest.contributes.hooks.some(
              (hook) => hook.event === event && hook.onError === 'deny'
            ) === true
      })
    }
  }
}

/** Points Orca's hook sites at this service's plugins, through the same path events take. */
export function installPluginHookRunner(
  service: Pick<PluginService, 'eventDelivery' | 'options'>,
  runtime?: { getTerminalHandleForPaneKey(paneKey: string): string | null }
): void {
  setAgentToolHookTerminalResolver(
    runtime ? (paneKey) => runtime.getTerminalHandleForPaneKey(paneKey) : null
  )
  const context = {
    ...service.eventDelivery,
    isEnabled: () => service.options.isPluginSystemEnabled()
  }
  setPluginHookRunner(createPluginHookRunner(context))
}
