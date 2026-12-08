import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { isPluginManifestId } from '../../../../shared/plugins/installation/plugin-id-format'
import { isQualifiedPluginKey } from '../../../../shared/plugins/frames/plugin-tab-key'
import {
  PLUGIN_PANEL_EVICTION_REASONS,
  pluginPanelEvictionLogLevel,
  pluginPanelEvictionLogLine
} from '../../../../shared/plugins/frames/plugin-panel-eviction'
import type { PluginLogLine } from '../../logging/plugin-log-buffer'

const evictionNoteSchema = lazyZodSchema(() =>
  z
    .object({
      pluginKey: z.string().refine(isQualifiedPluginKey),
      panelId: z.string().refine(isPluginManifestId),
      reason: z.enum(PLUGIN_PANEL_EVICTION_REASONS)
    })
    .strict()
)

export type PluginPanelEvictionLogService = {
  getDiscovered(): readonly { pluginKey?: string }[]
  captureLog(pluginKey: string): (level: PluginLogLine['level'], line: string) => void
}

/**
 * Writes why the renderer closed a kept panel's hidden page to that plugin's log. Only for a
 * plugin Orca knows, so a stray key never opens a log of its own. True when a line was written.
 */
export function logPluginPanelEviction(
  service: PluginPanelEvictionLogService,
  args: unknown
): boolean {
  const parsed = evictionNoteSchema.safeParse(args)
  if (
    !parsed.success ||
    !service.getDiscovered().some((plugin) => plugin.pluginKey === parsed.data.pluginKey)
  ) {
    return false
  }
  service.captureLog(parsed.data.pluginKey)(
    pluginPanelEvictionLogLevel(parsed.data.reason),
    pluginPanelEvictionLogLine(parsed.data)
  )
  return true
}
