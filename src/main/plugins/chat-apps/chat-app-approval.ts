import {
  approvedChatAppsSchema,
  findApprovedChatApp,
  mergeApprovedChatApps,
  takesFilesBack,
  withWithdrawalsOf,
  type ApprovedChatAppEntry,
  type ApprovedChatApps
} from '#shared/plugins/catalog/plugin-approved-chat-apps'
import type { PluginCatalogRelease } from '#shared/plugins/catalog/plugin-catalog-release'
import type { PluginBlockNotice } from '#shared/plugins/catalog/plugin-kill-list'
import { PLUGIN_CHAT_APPS_UNCHECKED } from '#shared/plugins/contributions/plugin-chat-app-contribution'
import type { PluginManifest } from '#shared/plugins/manifest/plugin-manifest'
import {
  PluginPublishedList,
  readPluginPublishedList,
  type PluginPublishedListKind
} from '../catalog/plugin-published-list'

const APPROVED_CHAT_APPS: PluginPublishedListKind<ApprovedChatApps> = {
  label: 'list of approved chat plugins',
  // Not in the kill list: released Orca refuses that whole file once it has another field.
  url: 'https://orca.dev/plugins/approved-chat-apps.json',
  fileName: 'plugin-approved-chat-apps.json',
  schema: approvedChatAppsSchema,
  merge: mergeApprovedChatApps,
  mergeRefused: withWithdrawalsOf,
  outdates: takesFilesBack
}

export class ApprovedChatAppsService extends PluginPublishedList<ApprovedChatApps> {
  constructor(pluginsDataDir: string, fetcher?: typeof fetch) {
    super(APPROVED_CHAT_APPS, pluginsDataDir, fetcher)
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

/** At the end of Orca: what runs stays approved until it is closed. */
export function stopRefreshingApprovedChatApps(): void {
  approved?.dispose()
}

type FindApproved = (pluginKey: string, contentHash: string) => ApprovedChatAppEntry | null
const findApproved: FindApproved = (...of) => approved?.find(...of) ?? null

function noticeOf(
  pluginKey: string,
  contentHash: string | null,
  find: FindApproved = findApproved
): PluginBlockNotice | null {
  if (contentHash === null) {
    return {
      unchecked: true,
      reason:
        'This Orca runs only chat app plugins that Orca has checked. To try your own, build Orca from source with ORCA_CHAT_APP_PLUGINS=main.'
    }
  }
  const entry = find(pluginKey, contentHash)
  return entry
    ? (entry.withdrawn ?? null)
    : { unchecked: true, reason: 'Orca has not checked this version of the plugin yet.' }
}

type ChatAppFiles = { pluginKey: string; manifest: PluginManifest; contentHash: string | null }

const needsApproval = ({ manifest }: ChatAppFiles): boolean =>
  !PLUGIN_CHAT_APPS_UNCHECKED && manifest.contributes.chatApps !== undefined

/** Why a plugin may not run although the person approved it: it has a chat app, and these are not
 *  files that Orca has checked. A development folder never is. */
export function chatAppApprovalNotice(
  plugin: ChatAppFiles,
  find?: FindApproved
): PluginBlockNotice | null {
  return needsApproval(plugin) ? noticeOf(plugin.pluginKey, plugin.contentHash, find) : null
}

/** The same by the list on the disk, for while plugins are off and no list is loaded. */
export async function readChatAppApprovalNotice(
  pluginsDataDir: string
): Promise<(plugin: ChatAppFiles) => PluginBlockNotice | null> {
  const list = await readPluginPublishedList(APPROVED_CHAT_APPS, pluginsDataDir).catch(() => null)
  return (plugin) =>
    chatAppApprovalNotice(plugin, (...of) => (list ? findApprovedChatApp(list, ...of) : null))
}

/** Whether Orca took back the files that are installed; not when it only cannot say. */
export function isChatAppTakenBack(plugin: ChatAppFiles | null): boolean {
  const notice = plugin && chatAppApprovalNotice(plugin)
  return Boolean(notice && !notice.unchecked)
}

/** The same for files that are about to be installed: since Orca loaded the list, they may have been
 *  checked, or taken back. Without the list of now nothing is installed. */
export async function latestChatAppApprovalNotice(
  plugin: ChatAppFiles
): Promise<PluginBlockNotice | null> {
  const isUnreachable =
    needsApproval(plugin) && plugin.contentHash !== null && !(await refreshApprovedChatApps())
  const notice = chatAppApprovalNotice(plugin)
  return isUnreachable && (!notice || notice.unchecked)
    ? {
        unchecked: true,
        unreachable: true,
        reason: 'Couldn’t check this plugin. Try again later.'
      }
    : notice
}

/** Loads the list now, and says whether that worked. Orca keeps the one it has when it did not. */
export async function refreshApprovedChatApps(): Promise<boolean> {
  try {
    return (await approved?.refresh()) !== undefined
  } catch (error) {
    console.warn('[plugins] could not load the list of approved chat plugins:', error)
    return false
  }
}

/** The same for a release that only a catalog describes so far. */
export function chatAppReleaseNotice(
  pluginKey: string,
  release: Pick<PluginCatalogRelease, 'contentHash' | 'contributes'>
): PluginBlockNotice | null {
  const hasChatApp = release.contributes?.some(({ kind }) => kind === 'chatApps') === true
  return PLUGIN_CHAT_APPS_UNCHECKED || !hasChatApp ? null : noticeOf(pluginKey, release.contentHash)
}
