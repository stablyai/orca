import type { PluginChatActivity } from '../../../shared/plugins/contributions/plugin-chat-activity'
import type { PluginLockEntry } from '../../../shared/plugins/installation/plugin-install-lockfile'
import type { PluginManifest } from '../../../shared/plugins/manifest/plugin-manifest'

export type ValidDiscoveredPlugin = {
  pluginKey: string
  rootDir: string
  /** `publisher` is always the derived one (the install directory's or the dev folder's). */
  manifest: PluginManifest
  chatActivity?: PluginChatActivity
  /** Fingerprint of the capabilities and trusted-worker execution tier. */
  consentFingerprint: string
  /** Content identity included in consent for declarative packs (see hashDeclarativePluginContent). */
  consentContentHash?: string | null
  /** Null for mutable dev trees. */
  contentHash: string | null
  /** Present for team requirements only and bound to the installed bytes. */
  teamPolicyInstall?: Pick<PluginLockEntry, 'pluginKey' | 'version' | 'source'>
  /** Dev worker plugins: hash of the working tree, so a save restarts the worker. */
  devRevision?: string | null
  /** Dev folders: the watcher's change count when this discovery read the folder. */
  devChangeCount?: number
  isDev: boolean
}

export type InvalidDiscoveredPlugin = {
  pluginKey?: string
  rootDir: string
  error: string
  devChangeCount?: number
  isDev: boolean
}

export type DiscoveredPlugin = ValidDiscoveredPlugin | InvalidDiscoveredPlugin

export function isInvalidDiscoveredPlugin(
  plugin: DiscoveredPlugin
): plugin is InvalidDiscoveredPlugin {
  return 'error' in plugin
}
