import { revealFloatingWorkspacePanel } from '@/store/workspaces/floating/floating-workspace-panel-reveal'
import { useAppStore } from '@/store'
import { parseRoutableExecutionHostId } from '#shared/execution-host/execution-host'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { openBotHostPageOrSay } from '@/lib/bots/hosts/bot-host-page'
import { readBots } from '@/lib/bot-catalog-snapshot'
import { isSameBot, type BotRef } from '@/lib/bot-hosts'
import type { BrowserOpenResult } from '@/lib/browser/navigation/browser-link-destination'
import { captureBrowserLinkReveal } from '@/lib/browser/navigation/browser-link-reveal'
import { openSystemHttpLinkReportingOutcome } from '@/lib/browser/navigation/http-link-routing'
import { activateBrowserWorkspaceTab } from '@/lib/browser/workspace/browser-workspace-tab-activation'
import { resolveSshWorkspaceBrowserRouteEligibility } from '@/lib/browser/workspace/ssh-workspace-browser-route-eligibility'
import { showBrowserOpenFailure } from '@/lib/browser/workspace/workspace-browser-open-failure-toast'
import { findFolderWorkspaceOwner } from '@/lib/workspace/ownership/folder-workspace-runtime-owner'
import {
  isCurrentTabWindowWorkspace,
  isWorkspaceOwnedByThisWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import {
  claimFloatingTerminalForThisWindow,
  isFloatingTerminalOwnedByThisWindow
} from '@/lib/workspace/ownership/window-ownership-index'
import { resolveWorktreeOperationRoute } from '@/lib/workspace/ownership/worktree-operation-route'
import {
  connectorBrowserChoices,
  type ConnectorBrowser,
  type ConnectorPageReturn
} from './connector-page-browser-policy'

const loadWorkspaceBrowser = () => import('@/lib/browser/workspace/workspace-browser-tab-open')

function connectorLinkContext(signal: AbortSignal) {
  return {
    linkIntent: null,
    isCurrentRequest: () => !signal.aborted,
    reuseWebsite: true,
    initialNavigationSignal: signal
  }
}

async function openInBotWorkspace(
  bot: BotRef,
  url: string,
  signal: AbortSignal,
  keepViewForForeignHome: boolean,
  onBeforeWorkspaceReveal?: () => void
): Promise<BrowserOpenResult | null> {
  const reveal = captureBrowserLinkReveal(useAppStore.getState)
  const { openWorkspaceBrowserTabForLink } = await loadWorkspaceBrowser()
  if (signal.aborted || !reveal.canReveal()) {
    return null
  }
  const listed = readBots().find((candidate) => isSameBot(candidate, bot))
  const host = parseRoutableExecutionHostId(bot.hostId)
  if (!host) {
    return null
  }
  const state = useAppStore.getState()
  const workspaceId = listed ? folderWorkspaceKey(listed.folderWorkspaceId) : null
  const route = workspaceId ? resolveWorktreeOperationRoute(state, workspaceId) : null
  if (!workspaceId || !route) {
    return host.kind === 'runtime' ? openInFloatingWorkspace(url, signal) : null
  }
  const environmentId = host.kind === 'runtime' ? host.environmentId : null
  if (route.executionHostId !== host.id || route.runtimeEnvironmentId !== environmentId) {
    return null
  }
  if (
    keepViewForForeignHome &&
    !isWorkspaceOwnedByThisWindow(workspaceId, host.id) &&
    !isCurrentTabWindowWorkspace(workspaceId, host.id)
  ) {
    if (!isFloatingTerminalOwnedByThisWindow()) {
      if (!(await claimFloatingTerminalForThisWindow()) || signal.aborted) {
        return null
      }
      // A release can finish without a transfer, and its ownership push can race the reply.
      const owned =
        isFloatingTerminalOwnedByThisWindow() ||
        isWorkspaceOwnedByThisWindow(
          FLOATING_TERMINAL_WORKTREE_ID,
          'local',
          await window.api.ownership?.get()
        )
      if (!owned || signal.aborted || !reveal.canReveal()) {
        return null
      }
    }
    return openInFloatingWorkspace(url, signal)
  }
  // An SSH deployment with routing on has no desktop-egress browser route in its workspace.
  if (
    host.kind === 'runtime' &&
    resolveSshWorkspaceBrowserRouteEligibility(host.id, state.settings, state.runtimeEnvironments)
      ?.eligible
  ) {
    return openInFloatingWorkspace(url, signal)
  }
  const opened = await openWorkspaceBrowserTabForLink({
    workspaceId,
    url,
    intent: { kind: 'url' },
    ...(host.kind === 'runtime' ? { browseFromThisDevice: true } : {}),
    ...(host.kind === 'ssh'
      ? { expectedSshConnectionId: host.targetId, allowSshDeviceBrowser: true }
      : {}),
    linkContext: {
      ...connectorLinkContext(signal),
      foreground: true,
      onBeforeReveal: onBeforeWorkspaceReveal
    }
  })
  if (opened.status !== 'opened') {
    return null
  }
  const current = useAppStore.getState()
  const { worktreeId, groupId, unifiedTabId } = opened.result
  const group = current.groupsByWorktree[worktreeId]?.find((entry) => entry.id === groupId)
  return current.activeView === 'terminal' &&
    current.activeWorktreeId === worktreeId &&
    current.activeGroupIdByWorktree[worktreeId] === groupId &&
    group?.activeTabId === unifiedTabId
    ? opened.result
    : null
}

async function openInFloatingWorkspace(
  url: string,
  signal: AbortSignal
): Promise<BrowserOpenResult | null> {
  const { openWorkspaceBrowserTabForLink } = await loadWorkspaceBrowser()
  const opened = await openWorkspaceBrowserTabForLink({
    workspaceId: FLOATING_TERMINAL_WORKTREE_ID,
    url,
    intent: { kind: 'url' },
    focusOnCreate: false,
    linkContext: connectorLinkContext(signal)
  })
  if (signal.aborted || opened.status !== 'opened') {
    return null
  }
  const state = useAppStore.getState()
  if (
    !revealFloatingWorkspacePanel(state, { openForWindow: state.openFloatingWorkspaceForWindow })
  ) {
    return null
  }
  const { worktreeId, browserWorkspaceId, browserPageId, executionHostId } = opened.result
  return activateBrowserWorkspaceTab({
    worktreeId,
    workspaceId: browserWorkspaceId,
    pageId: browserPageId,
    executionHostId
  })
    ? opened.result
    : null
}

async function openOnBotHost(bot: BotRef, url: string, signal: AbortSignal): Promise<boolean> {
  const host = parseRoutableExecutionHostId(bot.hostId)
  const listed = readBots().find((candidate) => isSameBot(candidate, bot))
  const state = useAppStore.getState()
  if (
    host?.kind === 'runtime' &&
    listed &&
    !findFolderWorkspaceOwner(state, listed.folderWorkspaceId, host.id)
  ) {
    // The bot list can arrive before its home's catalog row, which the page opens in.
    await state.fetchFolderWorkspaces({ runtimeEnvironmentId: host.environmentId })
    if (signal.aborted) {
      return false
    }
  }
  return new Promise((resolve) => {
    const cancel = (): void => finish(false)
    const finish = (opened: boolean): void => {
      signal.removeEventListener('abort', cancel)
      resolve(opened)
    }
    signal.addEventListener('abort', cancel, { once: true })
    const destination = openBotHostPageOrSay(bot.hostId, url, {
      bot,
      local: 'system',
      linkContext: { ...connectorLinkContext(signal), foreground: true },
      onBrowserOpenComplete: ({ pageId }) => finish(Boolean(pageId))
    })
    if (destination !== 'orca-browser') {
      finish(false)
    }
  })
}

export async function openConnectorPageIn(
  destination: ConnectorBrowser,
  bot: BotRef | null,
  url: string,
  signal: AbortSignal,
  {
    keepView,
    keepViewForForeignHome = false,
    onOpenedInOrca,
    onBeforeWorkspaceReveal
  }: {
    /** Some setup dialogs belong to the current view and must survive opening the local browser. */
    keepView?: boolean
    keepViewForForeignHome?: boolean
    onOpenedInOrca?: (localPage?: BrowserOpenResult) => void
    onBeforeWorkspaceReveal?: () => void
  } = {}
): Promise<boolean> {
  if (signal.aborted) {
    return false
  }
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    showBrowserOpenFailure(null)
    return false
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    showBrowserOpenFailure(null)
    return false
  }
  if (destination === 'regular') {
    return openSystemHttpLinkReportingOutcome(parsed.href)
  }
  if (!bot && !keepView) {
    return false
  }
  try {
    if (destination === 'paired') {
      if (!bot || bot.hostId === 'local') {
        return false
      }
      // The host opener brings workspace tabs forward before requesting the remote page.
      if (useAppStore.getState().activeView !== 'terminal') {
        onBeforeWorkspaceReveal?.()
      }
      const opened = await openOnBotHost(bot, parsed.href, signal)
      if (opened && !signal.aborted) {
        onOpenedInOrca?.()
        return true
      }
      return false
    }
    const localPage = await (keepView || !bot
      ? openInFloatingWorkspace(parsed.href, signal)
      : openInBotWorkspace(
          bot,
          parsed.href,
          signal,
          keepViewForForeignHome,
          onBeforeWorkspaceReveal
        ))
    if (signal.aborted) {
      return false
    }
    if (!localPage) {
      showBrowserOpenFailure(null)
      return false
    }
    onOpenedInOrca?.(localPage)
    return true
  } catch (error) {
    if (!signal.aborted) {
      showBrowserOpenFailure(error)
    }
    return false
  }
}

export function openConnectorPageByDefault(
  returnKind: ConnectorPageReturn,
  bot: BotRef | null,
  url: string,
  { googleBacked, signal }: { googleBacked?: boolean; signal?: AbortSignal } = {}
): Promise<boolean> {
  const [destination] = connectorBrowserChoices(returnKind, {
    hostId: bot?.hostId ?? 'local',
    googleBacked
  })
  return openConnectorPageIn(destination, bot, url, signal ?? new AbortController().signal)
}
