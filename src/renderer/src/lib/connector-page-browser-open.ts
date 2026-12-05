import { revealFloatingWorkspacePanel } from '@/components/floating-terminal/workspace/floating-workspace-panel-reveal'
import { useAppStore } from '@/store'
import { parseRoutableExecutionHostId } from '../../../shared/execution-host/execution-host'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../shared/workspace/identity/floating-workspace-id'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { openBotHostPageOrSay } from './bot-host-page'
import { readBots } from './bot-catalog-snapshot'
import { isSameBot, type BotRef } from './bot-hosts'
import type { BrowserOpenResult } from './browser/navigation/browser-link-destination'
import { captureBrowserLinkReveal } from './browser/navigation/browser-link-reveal'
import { openSystemHttpLinkReportingOutcome } from './browser/navigation/http-link-routing'
import { activateBrowserWorkspaceTab } from './browser/workspace/browser-workspace-tab-activation'
import { showBrowserOpenFailure } from './browser/workspace/workspace-browser-open-failure-toast'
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
  if (!listed || !host || host.kind === 'runtime') {
    return null
  }
  const workspaceId = folderWorkspaceKey(listed.folderWorkspaceId)
  const route = resolveWorktreeOperationRoute(useAppStore.getState(), workspaceId)
  if (route?.executionHostId !== host.id || route.runtimeEnvironmentId !== null) {
    return null
  }
  const opened = await openWorkspaceBrowserTabForLink({
    workspaceId,
    url,
    intent: { kind: 'url' },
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
  const state = useAppStore.getState()
  const { worktreeId, groupId, unifiedTabId } = opened.result
  const group = state.groupsByWorktree[worktreeId]?.find((entry) => entry.id === groupId)
  return state.activeView === 'terminal' &&
    state.activeWorktreeId === worktreeId &&
    state.activeGroupIdByWorktree[worktreeId] === groupId &&
    group?.activeTabId === unifiedTabId
    ? opened.result
    : null
}

// Paired desktops can have no local workspace. Keep their temporary local browser path here.
async function openPairedBotPageOnThisComputer(
  url: string,
  signal: AbortSignal,
  onBeforeWorkspaceReveal?: () => void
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
  onBeforeWorkspaceReveal?.()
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

function openOnBotHost(bot: BotRef, url: string, signal: AbortSignal): Promise<boolean> {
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
    onOpenedInOrca,
    onBeforeWorkspaceReveal
  }: {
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
  if (!bot) {
    return false
  }
  try {
    if (destination === 'paired') {
      if (bot.hostId === 'local') {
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
    const localPage =
      parseRoutableExecutionHostId(bot.hostId)?.kind === 'runtime'
        ? await openPairedBotPageOnThisComputer(parsed.href, signal, onBeforeWorkspaceReveal)
        : await openInBotWorkspace(bot, parsed.href, signal, onBeforeWorkspaceReveal)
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
