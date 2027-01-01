import { PLUGIN_HOST_API } from '#shared/plugins/workers/plugin-host-api'
import type { PluginUsageReport } from '#shared/plugins/contributions/plugin-usage-provider-contribution'
import { bind } from './plugin-host-method-bind'
import { PluginHostCallError } from './plugin-host-call-scope'

export type PublishPluginUsage = (report: PluginUsageReport, lifetime: AbortSignal) => boolean

export const PLUGIN_USAGE_HANDLERS = {
  'usage.publish': bind(PLUGIN_HOST_API['usage.publish'], async (report, { services, scope }) => {
    scope.assertActive()
    scope.signal?.throwIfAborted()
    const { workerLifetime } = scope
    if (!services.publishUsage || !workerLifetime) {
      throw new PluginHostCallError('unavailable', 'this Orca has no desktop usage surface')
    }
    if (!services.publishUsage(report, workerLifetime)) {
      throw new PluginHostCallError(
        'invalid_params',
        'usage reading is not available for this worker or provider'
      )
    }
    return { ok: true as const }
  })
}
