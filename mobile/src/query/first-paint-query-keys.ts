import type { QueryClient } from '@tanstack/react-query'
import { normalizeExecutionHostId } from '#shared/execution-host/execution-host'
import { agentHistoryStorage } from '../agent-history/agent-history-storage'
import { accountsSnapshotFamily, accountsSnapshotKey } from '../accounts/accounts-snapshot-stream'
import { automationCatalogStorage } from '../automations/automation-catalog-storage'
import { keptBotListsFamily, keptBotRowsFamily, keptBotsKey } from '../bots/hosts/kept-bot-lists'
import { fileDirectoryStorage, ROOT_DIRECTORY } from '../files/explorer/file-directory-storage'
import {
  HOST_LIST_TARGET,
  hostRepoCatalogQuery,
  hostRepoLabelsQuery,
  hostServerWorkspacesInput,
  hostServerWorkspacesQuery,
  hostWorktreeCatalogKey,
  hostWorktreeCatalogQuery,
  NO_HOST_LIST_INPUT
} from '../host-screen/catalog/host-list-queries'
import { lastDictationMicFamily, lastDictationMicKey } from '../dictation/last-dictation-mic'
import { hostViewFamily, hostViewKey } from '../host-screen/view-settings/host-view-memory'
import { hostProjectSectionsQuery } from '../host-screen/catalog/use-host-project-sections'
import { mcpServerListStorage } from '../mcp-servers/mcp-server-list-storage'
import { sessionTabsFamily, sessionTabsKey } from '../session/tabs/mobile-session-last-tabs'
import type { MobileSessionTab } from '../session/tabs/mobile-session-tabs'
import { terminalLastRowsFamily, terminalLastRowsKey } from '../session/tabs/terminal-last-rows'
import { storedSessionTabForPane } from '../session/tabs/notification-pane-tab'
import {
  primeStoredChatTranscripts,
  storedTabChatTranscriptIdentity
} from '../session/native-chat/transcript/persistence/mobile-native-chat-transcript-store'
import { gitStatusQuery } from '../source-control/changes/mobile-git-status-query'
import { lastBranchCommitsFamily } from '../source-control/changes/last-branch-commits'
import { firstPaintTaskKeys } from '../tasks/screen-state/task-query-storage'
import { hostQueryKey } from './host-query-key'
import {
  persistedHostQueryKey,
  restoreStoredHostQueries,
  type PersistedHostFamily,
  type PersistedHostQueryKey
} from './host-query-persistence'

function routeSegment(segment: string | undefined): string | null {
  if (!segment) {
    return null
  }
  try {
    return decodeURIComponent(segment)
  } catch {
    return null
  }
}

/**
 * The stored keys a route's first screen draws, read once before the page renders. Every other key
 * restores when a screen first observes it.
 */
export function firstPaintQueryKeys(hostId: string, route: URL): PersistedHostQueryKey[] {
  const [root, routeHost, screen, worktreeSegment] = route.pathname.split('/').filter(Boolean)
  if (root !== 'h' || routeSegment(routeHost) !== hostId) {
    return []
  }
  const hostListKey = <TData>(family: PersistedHostFamily<TData>) =>
    persistedHostQueryKey(
      family,
      hostQueryKey(hostId, family.family, HOST_LIST_TARGET, NO_HOST_LIST_INPUT)
    )
  if (screen === 'tasks') {
    return firstPaintTaskKeys(hostId)
  }
  if (screen === 'accounts') {
    return [persistedHostQueryKey(accountsSnapshotFamily, accountsSnapshotKey(hostId))].filter(
      (key) => key !== null
    )
  }
  // The computer's own list; a server's, picked there, restores as it is shown.
  if (screen === 'automations') {
    return [hostListKey(automationCatalogStorage)].filter((key) => key !== null)
  }
  if (screen === 'mcp') {
    return [hostListKey(mcpServerListStorage)].filter((key) => key !== null)
  }
  if (screen === 'new-workspace') {
    // The drawer's existing-workspace check and host labels.
    return [
      persistedHostQueryKey(hostWorktreeCatalogQuery, hostWorktreeCatalogKey(hostId)),
      hostListKey(hostRepoLabelsQuery)
    ].filter((key) => key !== null)
  }
  const keys =
    screen === undefined
      ? [
          persistedHostQueryKey(hostWorktreeCatalogQuery, hostWorktreeCatalogKey(hostId)),
          persistedHostQueryKey(hostViewFamily, hostViewKey(hostId)),
          persistedHostQueryKey(keptBotListsFamily, keptBotsKey(keptBotListsFamily, hostId)),
          persistedHostQueryKey(keptBotRowsFamily, keptBotsKey(keptBotRowsFamily, hostId)),
          persistedHostQueryKey(
            hostServerWorkspacesQuery,
            hostQueryKey(
              hostId,
              hostServerWorkspacesQuery.family,
              HOST_LIST_TARGET,
              hostServerWorkspacesInput(null)
            )
          ),
          hostListKey(hostRepoCatalogQuery),
          hostListKey(hostRepoLabelsQuery),
          hostListKey(hostProjectSectionsQuery)
        ]
      : workspaceScreenKeys(hostId, screen, route, routeSegment(worktreeSegment))
  return keys.filter((key) => key !== null)
}

function workspaceScreenKeys(
  hostId: string,
  screen: string,
  route: URL,
  worktreeId: string | null
): (PersistedHostQueryKey | null)[] {
  if (worktreeId === null) {
    return []
  }
  // The same exec WorkspaceRoute gives the screen; absent means the paired desktop.
  const exec = normalizeExecutionHostId(route.searchParams.get('executionHost')) ?? 'local'
  if (screen === 'session') {
    return [
      persistedHostQueryKey(sessionTabsFamily, sessionTabsKey(hostId, exec, worktreeId)),
      persistedHostQueryKey(terminalLastRowsFamily, terminalLastRowsKey(hostId, exec, worktreeId)),
      persistedHostQueryKey(lastDictationMicFamily, lastDictationMicKey(hostId))
    ]
  }
  const target = { exec, worktree: worktreeId }
  if (screen === 'files') {
    return [
      persistedHostQueryKey(
        fileDirectoryStorage,
        hostQueryKey(hostId, fileDirectoryStorage.family, target, ROOT_DIRECTORY)
      )
    ]
  }
  if (screen === 'agent-history') {
    return [
      persistedHostQueryKey(
        agentHistoryStorage,
        hostQueryKey(hostId, agentHistoryStorage.family, target, { scope: 'workspace' })
      )
    ]
  }
  if (screen === 'source-control') {
    return [
      persistedHostQueryKey(
        gitStatusQuery,
        hostQueryKey(hostId, gitStatusQuery.family, target, {})
      ),
      persistedHostQueryKey(
        lastBranchCommitsFamily,
        hostQueryKey(hostId, lastBranchCommitsFamily.family, target, {})
      )
    ]
  }
  return []
}

/**
 * The chat a session route opens on, named by its stored strip once the first read restored it: the boot's
 * second, dependent read. Null on other routes, and when the named pane, else the active tab, is no stored chat.
 */
function firstPaintChatTranscriptIdentity(
  queryClient: QueryClient,
  hostId: string,
  route: URL
): string | null {
  const [root, routeHost, screen, worktreeSegment] = route.pathname.split('/').filter(Boolean)
  const worktreeId = routeSegment(worktreeSegment)
  if (root !== 'h' || routeSegment(routeHost) !== hostId || screen !== 'session' || !worktreeId) {
    return null
  }
  const exec = normalizeExecutionHostId(route.searchParams.get('executionHost')) ?? 'local'
  const tabs = queryClient.getQueryData<MobileSessionTab[]>(
    sessionTabsKey(hostId, exec, worktreeId)
  )
  const target = tabs ? storedSessionTabForPane(tabs, route.searchParams.get('paneKey')) : null
  return target ? storedTabChatTranscriptIdentity(hostId, worktreeId, target) : null
}

/** Brings what the phone keeps of a route's first screen into memory: its queries, then the chat they name. */
export async function restoreRoute(
  queryClient: QueryClient,
  hostId: string,
  href: string
): Promise<void> {
  const route = new URL(href, 'https://orca.invalid')
  await restoreStoredHostQueries(queryClient, firstPaintQueryKeys(hostId, route))
  const chat = firstPaintChatTranscriptIdentity(queryClient, hostId, route)
  await (chat ? primeStoredChatTranscripts([chat]) : undefined)
}
