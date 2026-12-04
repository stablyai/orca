// Where a sign-in page for a host's bots opens. This app's own bots: as before. A paired server's
// bots: always in that server's own page in Orca's browser, whatever the link setting says, so the
// page has the server's own logins and its traffic, a 127.0.0.1 return included, goes through the
// server. The link setting still picks foreground or background there.
import { useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { useAppStore } from '@/store'
import { resolveNativeChatHttpLinkSourceOwner } from '@/components/native-chat/links/actions/native-chat-http-link-source-owner'
import {
  canOpenWorkspaceBrowserTabOnRuntime,
  isExpectedSshBrowserRoute
} from './browser/workspace/workspace-browser-route-eligibility'
import { getWorkspaceClientCreationActionPolicy } from './workspace/creation/surface-policy/client-creation-action-policy'
import { resolveWorktreeOperationRoute } from './workspace/ownership/worktree-operation-route'
import type { AppState } from '@/store/types'
import { openBotToolSignInPage } from '@/components/bots/bot-tool-sign-in-state'
import { openAppHttpLink } from './browser/navigation/app-http-link-open'
import type { OpenHttpLinkOptions } from './browser/navigation/http-link-destinations'
import {
  openOwnedHttpLink,
  type HttpLinkDestination,
  type HttpLinkSourceOwner
} from './browser/navigation/http-link-routing'
import { readBotHostListed, readBots, subscribeToBotChanges } from './bot-catalog-snapshot'
import { useHostBots } from './bot-catalog'
import { botHostNeedsBotMessage } from '@/components/bots/bot-host-copy'
import { isSameBot, type BotRef } from './bot-hosts'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'

export type BotHostPageOptions = {
  /** The bot the page is for, whose workspace it must open in; without one, any bot of the host
   *  lends its workspace. */
  bot?: BotRef
  /** This app's own bots: `system` opens the system browser, `link-setting` follows "Open links in Orca". */
  local: 'system' | 'link-setting'
  onBrowserOpenComplete?: OpenHttpLinkOptions['onBrowserOpenComplete']
  linkContext?: OpenHttpLinkOptions['linkContext']
}

/** Opens the page; `unrouted` when a server's page couldn't open in its own session, so nothing opened. */
export function openBotHostPage(
  hostId: ExecutionHostId,
  url: string,
  options: BotHostPageOptions
): HttpLinkDestination | 'unrouted' {
  if (hostId === LOCAL_EXECUTION_HOST_ID) {
    if (options.local === 'link-setting') {
      return openAppHttpLink(url)
    }
    openBotToolSignInPage(url)
    return 'system-browser'
  }
  return openOnServer(hostId, url, options.bot, options) ? 'orca-browser' : 'unrouted'
}

/**
 * Opens the page as `openBotHostPage` does, and says so when a server's couldn't open in its own
 * session: it never falls back to this computer's browser, whose logins aren't the server's.
 */
export function openBotHostPageOrSay(
  hostId: ExecutionHostId,
  url: string,
  options: BotHostPageOptions
): HttpLinkDestination | 'unrouted' {
  const opened = openBotHostPage(hostId, url, options)
  if (opened === 'unrouted') {
    toast.error(
      options.bot && !hostBot(hostId, options.bot)
        ? translate(
            'bots.host.botWorkspaceUnavailable',
            'This agent’s workspace isn’t available here now, so the page can’t open in it.'
          )
        : botHostUnroutedMessage(hostId)
    )
  }
  return opened
}

/** Why a server's page opened nowhere: it has no bot to open it in, or its browser isn't reachable now. */
export function botHostUnroutedMessage(hostId: ExecutionHostId): string {
  const host = selectExecutionHostDisplayLabel(useAppStore.getState(), hostId)
  return botHostHasPageBot(hostId)
    ? translate(
        'bots.host.pageUnrouted',
        'Can’t reach {{host}} to open this page in its browser. Reconnect {{host}}, then try again.',
        { host }
      )
    : botHostNeedsBotMessage(host)
}

/** Whether the host has a bot whose workspace its pages can open in; this computer needs none. */
export function botHostHasPageBot(hostId: ExecutionHostId): boolean {
  return hostId === LOCAL_EXECUTION_HOST_ID || hostBot(hostId) !== undefined
}

/** `botHostHasPageBot`, kept current: whether the host's sign-in pages can open from here. */
export function useBotHostPagesOpen(hostId: ExecutionHostId): boolean {
  const hasBot = useHostBots(hostId).length > 0
  return hostId === LOCAL_EXECUTION_HOST_ID || hasBot
}

/** The host's pages can't open because its list came back with no bot; not while that list is pending. */
export function useBotHostNeedsBot(hostId: ExecutionHostId): boolean {
  const pagesOpen = useBotHostPagesOpen(hostId)
  const listed = useSyncExternalStore(subscribeToBotChanges, () => readBotHostListed(hostId))
  return listed && !pagesOpen
}

/** The named bot, or with none named any bot of the host; never another bot in place of the named. */
function hostBot(hostId: ExecutionHostId, ref?: BotRef) {
  const bots = readBots()
  return ref
    ? bots.find((entry) => isSameBot(entry, ref))
    : bots.find((entry) => entry.hostId === hostId)
}

/** Opens the page in a workspace of the host's bots, only if that page's owner is the host itself. */
export function openOnServer(
  hostId: ExecutionHostId,
  url: string,
  ref?: BotRef,
  completion?: Pick<BotHostPageOptions, 'onBrowserOpenComplete' | 'linkContext'>
): boolean {
  const bot = hostBot(hostId, ref)
  if (!bot) {
    return false
  }
  const worktreeId = folderWorkspaceKey(bot.folderWorkspaceId)
  // An Orca-browser page is owned as resolved here; routed only when that owner is another computer.
  const state = useAppStore.getState()
  const owner = resolveNativeChatHttpLinkSourceOwner(state, worktreeId)
  // Decided before opening: a link the workspace's browser can't host would go to the system browser.
  if (
    (owner.kind !== 'runtime' && owner.kind !== 'ssh') ||
    !canOpenServerOwnedBrowser(state, worktreeId, owner)
  ) {
    return false
  }
  const opened = completion?.linkContext
    ? openOwnedHttpLink(url, {
        worktreeId,
        sourceOwner: owner,
        allowRemoteInApp: true,
        forceInApp: true,
        linkContext: completion.linkContext,
        onBrowserOpenComplete: completion.onBrowserOpenComplete
      })
    : openAppHttpLink(url, { worktreeId, forceInApp: true })
  return opened === 'orca-browser'
}

// The server's own browser only: never this device's, even when its SSH host browses from here.
function canOpenServerOwnedBrowser(
  state: AppState,
  worktreeId: string,
  owner: HttpLinkSourceOwner
): boolean {
  if (owner.kind === 'runtime') {
    return canOpenWorkspaceBrowserTabOnRuntime(state, worktreeId, owner.runtimeEnvironmentId)
  }
  return (
    owner.kind === 'ssh' &&
    isExpectedSshBrowserRoute(
      state,
      getWorkspaceClientCreationActionPolicy(state, worktreeId)['managed-browser'],
      resolveWorktreeOperationRoute(state, worktreeId),
      worktreeId,
      owner.connectionId
    )
  )
}
