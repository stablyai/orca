import type { PluginManifest } from '#shared/plugins/manifest/plugin-manifest'
import type { PluginHostListEntry } from '#shared/plugins/plugin-list-entry'

type LinkRoutes = NonNullable<PluginHostListEntry['linkRoutes']>

/** The routes "Enable" or "Install & enable" approves. A plugin not installed yet has only its previewed manifest. */
export function pluginReviewLinkRoutes(
  installed: Pick<PluginHostListEntry, 'linkRoutes'> | null,
  preview: { manifest: PluginManifest } | null
): LinkRoutes {
  return (installed ? installed.linkRoutes : preview?.manifest.contributes.linkRoutes) ?? []
}
