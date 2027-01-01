import type { PluginManifest } from '#shared/plugins/manifest/plugin-manifest'

/** A plugin with `contributes.chatApps` keeps a chat app connected from its worker. While chat apps
 *  are switched off, no manifest has that list. */
export function pluginHoldsConnection(manifest: PluginManifest): boolean {
  return (
    // Desktop app only for now: a server without a window has nobody to sign in.
    !process.argv.includes('--serve') &&
    manifest.main !== undefined &&
    manifest.contributes.chatApps !== undefined
  )
}
