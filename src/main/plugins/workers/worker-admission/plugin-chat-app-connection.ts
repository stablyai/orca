import type { PluginManifest } from '#shared/plugins/manifest/plugin-manifest'

/** Developer switch: unset, no plugin holds a connection and every worker keeps the usual rules. */
export const CHAT_APP_PLUGINS_ENV = 'ORCA_CHAT_APP_PLUGINS'

/** A plugin with `contributes.chatApps` keeps a chat app connected from its worker. */
export function pluginHoldsConnection(manifest: PluginManifest): boolean {
  if (
    process.env[CHAT_APP_PLUGINS_ENV] !== '1' ||
    // Desktop app only for now: a server without a window has nobody to sign in.
    process.argv.includes('--serve') ||
    manifest.main === undefined
  ) {
    return false
  }
  // Why Reflect: this must also read manifests whose schema does not name the point yet.
  const chatApps: unknown = Reflect.get(manifest.contributes, 'chatApps')
  return Array.isArray(chatApps) && chatApps.length > 0
}
