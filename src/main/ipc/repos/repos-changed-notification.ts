import type { RuntimeEventsPart } from '../../runtime/events/runtime-events-part'
import type { RuntimeBotsPart } from '../../runtime/agent-session/runtime-bots-part'
import {
  broadcastToFullWindowsOrFallback,
  type BroadcastableWindow
} from '../../host/full-window-broadcast-port'
import { wakeFolderRepoGitUpgradeWatch } from '../../workspaces/catalog/folder-repo-git-upgrade-wake'
import { scheduleCurrentWorktreeBaseDirectoryWatcherSync } from '../../workspaces/watchers/base-directory/worktree-base-directory-watcher'

type RepoRemoteClientNotifier = {
  parts: {
    bots: Pick<RuntimeBotsPart, 'notifyProjectBoundBotMcpScopesChanged'>
    events: Pick<
      RuntimeEventsPart,
      'notifyReposChangedForRemoteClients' | 'notifyAutomationsChanged'
    >
  }
}

let repoRemoteClientNotifier: RepoRemoteClientNotifier | null = null

export function setRepoRemoteClientNotifier(notifier: RepoRemoteClientNotifier): void {
  repoRemoteClientNotifier = notifier
}

export function notifyReposChanged(
  mainWindow: BroadcastableWindow | null,
  options?: { folderUnreadOnly: boolean }
): void {
  wakeFolderRepoGitUpgradeWatch()
  broadcastToFullWindowsOrFallback(mainWindow, 'repos:changed')
  // Paired clients refetch only on this event, including host-side deletes and renames (#11994).
  broadcast('repo', () =>
    repoRemoteClientNotifier?.parts.events.notifyReposChangedForRemoteClients()
  )
  // Project changes can move automation owners (STA-12812). A folder's unread flag can't.
  if (!options?.folderUnreadOnly) {
    broadcast('automation', () =>
      repoRemoteClientNotifier?.parts.events.notifyAutomationsChanged({ reason: 'definition' })
    )
  }
  // Project-bound bots derive host MCP scope and checklist exclusions from the project's local repos.
  broadcast('bot-mcp-scope', () =>
    repoRemoteClientNotifier?.parts.bots.notifyProjectBoundBotMcpScopesChanged()
  )
  scheduleCurrentWorktreeBaseDirectoryWatcherSync()
}

// Broadcast failure must not reject an already committed mutation or skip the other broadcast.
function broadcast(kind: string, send: () => void): void {
  try {
    send()
  } catch (err) {
    console.error(`[repos] failed to notify ${kind} change for a repo change`, err)
  }
}
