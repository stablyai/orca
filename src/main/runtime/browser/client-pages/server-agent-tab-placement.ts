import { normalizeBrowserNavigationUrl } from '#shared/browser/navigation/browser-url'
import {
  isEphemeralBrowserPageId,
  ORCA_BROWSER_BLANK_URL
} from '#shared/browser/browser-blank-page'
import { botShareUsable } from '#shared/bots/sharing/bot-team-shares'
import { folderWorkspaceKey, workspaceKeyOfRow } from '#shared/workspace/identity/workspace-scope'
import type { Bot } from '#shared/bot-types'
import {
  botOwnerOf,
  type BotWorkspacePlaceStore
} from '../../../bots/workspaces/bot-workspace-place'
import { knownHostInstallationId } from '../../hosts/platform-probe/host-descriptor'
import { getCanonicalUserDataPath } from '../../../persistence/loading-store/user-data-path'
import {
  assertClientOpenableUrl,
  canPlacePairedPage,
  createBrowserPageOnPairedHost,
  DEFAULT_BROWSER_PROFILE_ID,
  type BrowserClientPageOpeningHost
} from './browser-client-page-opening'

import { activeBrowserDesktopDeviceIdsForRegistry } from '../../browser-host/leases/browser-host-lease-controllers'
import type {
  ReadBrowserWorkspace,
  RuntimeBrowserCommandHost
} from '../commands/browser-command-contracts'

type SharedBotStore = Omit<BotWorkspacePlaceStore, 'getBots'> & {
  getBots?: () => readonly Pick<Bot, 'id' | 'folderWorkspaceId' | 'shares'>[]
}

/** True when the workspace is, or nests under, a teammate-shared bot's Home; read only if one exists. */
export async function isSharedBotWorkspace(
  store: SharedBotStore | null,
  readWorkspace: ReadBrowserWorkspace
): Promise<boolean> {
  const sharedBots = (store?.getBots?.() ?? []).filter((bot) =>
    bot.shares?.some((share) => share.kind === 'account' && botShareUsable(share))
  )
  if (sharedBots.length === 0) {
    return false
  }
  const workspace = await readWorkspace()
  if (!workspace) {
    return false
  }
  const key = workspaceKeyOfRow(workspace.id)
  // A shared bot's Home counts even when bots are disabled or another live stamp wins.
  if (sharedBots.some((bot) => folderWorkspaceKey(bot.folderWorkspaceId) === key)) {
    return true
  }
  const ownInstallationId = knownHostInstallationId(getCanonicalUserDataPath())
  const owner = botOwnerOf(
    store,
    { workspaceId: key, executionHostId: workspace.hostId },
    { ownInstallationId }
  )
  return (
    owner?.kind === 'bot' &&
    sharedBots.some((bot) => bot.id === owner.botId) &&
    (!ownInstallationId || !owner.installationId || owner.installationId === ownInstallationId)
  )
}

/** True when placing an agent tab on a single paired desktop would hide it from other members or desktops. */
export async function hasSharedBrowserAudience(
  host: Pick<
    RuntimeBrowserCommandHost,
    'getBrowserHostLeaseRegistry' | 'getBrowserHostRequestRegistry' | 'isSharedBrowserWorkspace'
  >,
  readWorkspace: ReadBrowserWorkspace,
  signal?: AbortSignal
): Promise<boolean> {
  const leases = host.getBrowserHostLeaseRegistry()
  const requests = host.getBrowserHostRequestRegistry()
  const deviceIds = activeBrowserDesktopDeviceIdsForRegistry(leases)
  for (const deviceId of requests.volunteerDeviceIds?.() ?? []) {
    deviceIds.add(deviceId)
  }
  signal?.throwIfAborted()
  const shared = deviceIds.size > 1 || Boolean(await host.isSharedBrowserWorkspace?.(readWorkspace))
  signal?.throwIfAborted()
  return shared
}

/** A tab this server's own agents open goes on a paired desktop when one can host it (#41682). */
export function opensOnPairedDesktop(
  host: Pick<
    BrowserClientPageOpeningHost,
    'getBrowserHostLeaseRegistry' | 'getBrowserHostRequestRegistry'
  >,
  params: { placement?: unknown; worktree?: string; url?: string; page?: string } | undefined,
  caller: { pairedDeviceId?: string; agent?: true; opensPageLink?: boolean } | undefined,
  hasOwnBrowser: boolean
): boolean {
  // Non-agent paired callers (desktop/mobile UI) choose their own placement, and a page link opens beside its opener.
  if (params?.placement || (caller?.pairedDeviceId && !caller.agent) || caller?.opensPageLink) {
    return false
  }
  // Keep what this host's own browser can do better.
  if (hasOwnBrowser && pairedDesktopTabMismatch(params) !== null) {
    return false
  }
  // With a browser to fall back on, only a desktop that can be asked is worth a request.
  return hasOwnBrowser
    ? host.getBrowserHostRequestRegistry().hasVolunteer()
    : canPlacePairedPage(host)
}

/** Why a paired desktop can't open this agent tab, or null when it can. A split opens plain there. */
export function pairedDesktopTabMismatch(
  params: { worktree?: string; url?: string; page?: string; ephemeral?: boolean } | undefined
): string | null {
  if (!params?.worktree) {
    return 'An Orca desktop opens agent tabs only inside a workspace; run tab create from one or pass --worktree.'
  }
  if (!isDesktopOpenableUrl(params.url)) {
    return 'An Orca desktop opens only http(s) pages for this host.'
  }
  // The runtime mints the preview id after rejecting caller-supplied ids.
  if (params.page && !(params.ephemeral && isEphemeralBrowserPageId(params.page))) {
    return "An Orca desktop can't open a tab under a page id this host picks."
  }
  return null
}

// Match what the desktop opens, so `localhost:3000` counts as the web URL it becomes there.
function isDesktopOpenableUrl(url: string | undefined): boolean {
  const normalized = url === undefined ? null : normalizeBrowserNavigationUrl(url)
  if (url === undefined || normalized === ORCA_BROWSER_BLANK_URL) {
    return true
  }
  try {
    assertClientOpenableUrl(normalized ?? url)
    return true
  } catch {
    return false
  }
}

/** `serverPage` opens it in this server's own browser, which phones stream, when no desktop takes it. */
export function openBrowserUrlOnClient(
  host: BrowserClientPageOpeningHost,
  params: { url: string; worktree: string },
  signal?: AbortSignal,
  serverPage?: () => Promise<{ browserPageId: string }>,
  browserProfileId: string = DEFAULT_BROWSER_PROFILE_ID
): Promise<{ browserPageId: string }> {
  assertClientOpenableUrl(params.url)
  return createBrowserPageOnPairedHost(
    host,
    { url: params.url, worktree: params.worktree, activate: true, navigation: 'caller' },
    browserProfileId,
    serverPage,
    signal
  )
}
