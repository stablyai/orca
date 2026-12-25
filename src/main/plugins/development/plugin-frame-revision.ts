import { app } from 'electron'
import { pluginFrameContentRevision } from './plugin-dev-revision'

/**
 * The `rev` a plugin frame guest URL carries: the Orca version plus the plugin's own content
 * revision. The version prefix remounts guests after an app upgrade even when the plugin is
 * unchanged, so a persisted frame partition cannot serve stale state for the same URL.
 */
export function pluginFrameGuestRevision(plugin: {
  contentHash?: string | null
  rootDir: string
}): string {
  return `${app.getVersion()}-${pluginFrameContentRevision(plugin)}`
}
