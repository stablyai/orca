import { revealFloatingWorkspacePanel } from '@/components/floating-terminal/workspace/floating-workspace-panel-reveal'
import { leaveSettingsThen } from '@/components/settings/page/settings-leave-guard'
import { useAppStore } from '@/store'
import { settingsWindowOpenCount } from '@/store/slices/ui/settings-window-auto-close'
import { parseRoutableExecutionHostId } from '../../../shared/execution-host/execution-host'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../shared/workspace/identity/floating-workspace-id'
import { isFloatingWorkspaceId } from '../../../shared/workspace/identity/floating-workspace-worktree'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { openBotHostPageOrSay } from './bot-host-page'
import { readBots } from './bot-catalog-snapshot'
import { isSameBot, type BotRef } from './bot-hosts'
import type { BrowserOpenResult } from './browser/navigation/browser-link-destination'
import { captureBrowserLinkReveal } from './browser/navigation/browser-link-reveal'
import { openSystemHttpLinkReportingOutcome } from './browser/navigation/http-link-routing'
import { activateBrowserWorkspaceTab } from './browser/workspace/browser-workspace-tab-activation'
import { resolveSshWorkspaceBrowserRouteEligibility } from './browser/workspace/ssh-workspace-browser-route-eligibility'
import { showBrowserOpenFailure } from './browser/workspace/workspace-browser-open-failure-toast'
import { findFolderWorkspaceOwner } from './workspace/ownership/folder-workspace-runtime-owner'
import { resolveWorktreeOperationRoute } from './workspace/ownership/worktree-operation-route'
import {
  connectorBrowserChoices,
  type ConnectorBrowser,
  type ConnectorPageReturn
} from './connector-page-browser-policy'

const loadWorkspaceBrowser = () => import('./browser/workspace/workspace-browser-tab-open')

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

/**
 * Floating Settings would cover the workspace tab it opened; the floating browser sits above it instead.
 * Captured before the open, so a Settings visit started meanwhile stays open.
 */
export function captureSettingsLeaveForWorkspaceTab(): () => void {
  const opensAtStart = settingsWindowOpenCount()
  const stillOpenFromStart = (): boolean =>
    useAppStore.getState().settingsWindowOpen && settingsWindowOpenCount() === opensAtStart
  return () => {
    if (stillOpenFromStart()) {
      void leaveSettingsThen(stillOpenFromStart, () => useAppStore.getState().closeSettingsPage())
    }
  }
}

export async function openConnectorPageIn(
  destination: ConnectorBrowser,
  bot: BotRef | null,
  url: string,
  signal: AbortSignal,
  {
    keepView,
    onOpenedInOrca,
    onBeforeWorkspaceReveal
  }: {
    /** Some setup dialogs belong to the current view and must survive opening the local browser. */
    keepView?: boolean
    onOpenedInOrca?: (localPage?: BrowserOpenResult) => void
    onBeforeWorkspaceReveal?: () => void
  } = {}
): Promise<boolean> {
  if (signal.aborted) {
    return false
  }
  const leaveSettingsForWorkspaceTab = captureSettingsLeaveForWorkspaceTab()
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
  if (!bot) {
    return false
  }
  try {
    if (destination === 'paired') {
      if (bot.hostId === 'local') {
        return false
      }
      // The host opener can switch workspaces mid-open, which closes floating Settings and unmounts the caller.
      const { activeView, settingsWindowOpen } = useAppStore.getState()
      if (activeView !== 'terminal' || settingsWindowOpen) {
        onBeforeWorkspaceReveal?.()
      }
      const opened = await openOnBotHost(bot, parsed.href, signal)
      if (opened && !signal.aborted) {
        onOpenedInOrca?.()
        leaveSettingsForWorkspaceTab()
        return true
      }
      return false
    }
    const localPage = await (keepView
      ? openInFloatingWorkspace(parsed.href, signal)
      : openInBotWorkspace(bot, parsed.href, signal, onBeforeWorkspaceReveal))
    if (signal.aborted) {
      return false
    }
    if (!localPage) {
      showBrowserOpenFailure(null)
      return false
    }
    onOpenedInOrca?.(localPage)
    if (!isFloatingWorkspaceId(localPage.worktreeId)) {
      leaveSettingsForWorkspaceTab()
    }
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
