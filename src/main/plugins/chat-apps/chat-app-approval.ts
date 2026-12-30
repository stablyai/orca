import {
  approvedChatAppsSchema,
  findApprovedChatApp,
  mergeApprovedChatApps,
  type ApprovedChatAppEntry,
  type ApprovedChatApps
} from '#shared/plugins/catalog/plugin-approved-chat-apps'
import type { PluginCatalogRelease } from '#shared/plugins/catalog/plugin-catalog-release'
import type { PluginBlockNotice } from '#shared/plugins/catalog/plugin-kill-list'
import { PLUGIN_CHAT_APPS_UNCHECKED } from '#shared/plugins/contributions/plugin-chat-app-contribution'
import type { PluginManifest } from '#shared/plugins/manifest/plugin-manifest'
import { PluginPublishedList } from '../catalog/plugin-published-list'

export class ApprovedChatAppsService extends PluginPublishedList<ApprovedChatApps> {
  constructor(pluginsDataDir: string, fetcher?: typeof fetch) {
    super(
      {
        label: 'list of approved chat plugins',
        // Not in the kill list: released Orca refuses that whole file once it has another field.
        url: 'https://orca.dev/plugins/approved-chat-apps.json',
        fileName: 'plugin-approved-chat-apps.json',
        schema: approvedChatAppsSchema,
        merge: mergeApprovedChatApps
      },
      pluginsDataDir,
      fetcher
    )
  }

  find(pluginKey: string, contentHash: string): ApprovedChatAppEntry | null {
    return this.list ? findApprovedChatApp(this.list, pluginKey, contentHash) : null
  }
}

let approved: ApprovedChatAppsService | null = null

/** Until there is a list, and without one, no chat app plugin is approved. */
export function bindApprovedChatApps(next: ApprovedChatAppsService | null): void {
  approved?.dispose()
  approved = next
}

function noticeOf(pluginKey: string, contentHash: string | null): PluginBlockNotice | null {
  if (contentHash === null) {
    return {
      unchecked: true,
      reason:
        'This Orca runs only chat app plugins that Orca has checked. To try your own, build Orca from source with ORCA_CHAT_APP_PLUGINS=main.'
    }
  }
  const entry = approved?.find(pluginKey, contentHash)
  return entry
    ? (entry.withdrawn ?? null)
    : { unchecked: true, reason: 'Orca has not checked this version of the plugin yet.' }
}

/** Why a plugin may not run although the person approved it: it has a chat app, and these are not
 *  files that Orca has checked. A development folder never is. */
export function chatAppApprovalNotice(plugin: {
  pluginKey: string
  manifest: PluginManifest
  contentHash: string | null
}): PluginBlockNotice | null {
  return PLUGIN_CHAT_APPS_UNCHECKED || plugin.manifest.contributes.chatApps === undefined
    ? null
    : noticeOf(plugin.pluginKey, plugin.contentHash)
}

/** The same for files that are about to be installed: they may be newer than the list Orca has. */
export async function latestChatAppApprovalNotice(
  plugin: Parameters<typeof chatAppApprovalNotice>[0]
): Promise<PluginBlockNotice | null> {
  if (chatAppApprovalNotice(plugin)?.unchecked) {
    await refreshApprovedChatApps()
  }
  return chatAppApprovalNotice(plugin)
}

/** Loads the list now. Orca keeps the one it has when that fails. */
export async function refreshApprovedChatApps(): Promise<void> {
  await approved?.refresh().catch((error: unknown) => {
    console.warn('[plugins] could not load the list of approved chat plugins:', error)
  })
}

/** The same for a release that only a catalog describes so far. */
export function chatAppReleaseNotice(
  pluginKey: string,
  release: Pick<PluginCatalogRelease, 'contentHash' | 'contributes'>
): PluginBlockNotice | null {
  const hasChatApp = release.contributes?.some(({ kind }) => kind === 'chatApps') === true
  return PLUGIN_CHAT_APPS_UNCHECKED || !hasChatApp ? null : noticeOf(pluginKey, release.contentHash)
}
