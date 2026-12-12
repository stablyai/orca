import { normalizeBrowserNavigationUrl } from '../../../../shared/browser/navigation/browser-url'
import { ORCA_BROWSER_BLANK_URL } from '../../../../shared/browser/browser-blank-page'
import { botShareUsable } from '../../../../shared/bots/bot-team-shares'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  agentHasWorkspace,
  type AgentWorkspaceSet
} from '../../workspaces/process-listing/agent-workspace-set'
import type { Bot } from '../../../../shared/bot-types'
import {
  assertClientOpenableUrl,
  canPlacePairedPage,
  createBrowserPageOnPairedHost,
  DEFAULT_BROWSER_PROFILE_ID,
  type BrowserClientPageOpeningHost
} from './browser-client-page-opening'

import { activeBrowserDesktopDeviceIdsForRegistry } from '../../browser-host/leases/browser-host-lease-controllers'
import type { RuntimeBrowserCommandHost } from '../commands/browser-command-contracts'

/** True when `worktreeId` belongs to a bot shared with at least one teammate account. */
export async function isSharedBotWorkspace(
  bots: readonly Pick<Bot, 'id' | 'folderWorkspaceId' | 'shares'>[],
  readAgentWorkspaceSet: (botId: string) => Promise<AgentWorkspaceSet | null>,
  worktreeId: string
): Promise<boolean> {
  const sharedBots = bots.filter((bot) =>
    bot.shares?.some((share) => share.kind === 'account' && botShareUsable(share))
  )
  for (const bot of sharedBots) {
    if (folderWorkspaceKey(bot.folderWorkspaceId) === worktreeId) {
      return true
    }
  }
  for (const bot of sharedBots) {
    const workspaces = await readAgentWorkspaceSet(bot.id)
    if (workspaces && agentHasWorkspace(workspaces, worktreeId)) {
      return true
    }
  }
  return false
}

/** True when placing an agent tab on a single paired desktop would hide it from other members or desktops. */
export async function hasSharedBrowserAudience(
  host: Pick<
    RuntimeBrowserCommandHost,
    'getBrowserHostLeaseRegistry' | 'getBrowserHostRequestRegistry' | 'isSharedBrowserWorkspace'
  >,
  worktreeId: string | undefined,
  signal?: AbortSignal
): Promise<boolean> {
  const leases = host.getBrowserHostLeaseRegistry()
  const requests = host.getBrowserHostRequestRegistry()
  const deviceIds = activeBrowserDesktopDeviceIdsForRegistry(leases)
  for (const deviceId of requests.volunteerDeviceIds?.() ?? []) {
    deviceIds.add(deviceId)
  }
  signal?.throwIfAborted()
  const shared =
    deviceIds.size > 1 ||
    (worktreeId !== undefined && Boolean(await host.isSharedBrowserWorkspace?.(worktreeId)))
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
  params: { worktree?: string; url?: string; page?: string } | undefined
): string | null {
  if (!params?.worktree) {
    return 'An Orca desktop opens agent tabs only inside a workspace; run tab create from one or pass --worktree.'
  }
  if (!isDesktopOpenableUrl(params.url)) {
    return 'An Orca desktop opens only http(s) pages for this host.'
  }
  if (params.page) {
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
  serverPage?: () => Promise<{ browserPageId: string }>
): Promise<{ browserPageId: string }> {
  assertClientOpenableUrl(params.url)
  return createBrowserPageOnPairedHost(
    host,
    { url: params.url, worktree: params.worktree, activate: true, navigation: 'caller' },
    DEFAULT_BROWSER_PROFILE_ID,
    serverPage,
    signal
  )
}
