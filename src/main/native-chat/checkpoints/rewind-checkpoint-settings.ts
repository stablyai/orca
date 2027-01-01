import type { AgentSessionExecutionLocation } from '#shared/agent-session/lifecycle/agent-session-record'
import {
  resolveRepoRewindCheckpointsEnabled,
  type ResolvedRewindCheckpointsEnabled
} from '#shared/native-chat/settings/native-chat-rewind-checkpoints'
import type { Repo } from '#shared/repository/repo-types'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  normalizeWorkspaceSessionKeyToWorkspaceId,
  parseWorkspaceKey
} from '#shared/workspace/identity/workspace-scope'
import { splitWorktreeId } from '#shared/worktree/id'

type RewindCheckpointSettingsStore = {
  getSettings: () => Partial<Pick<GlobalSettings, 'nativeChatRewindCheckpoints'>>
  getRepoForHost?: (
    id: string,
    hostId: AgentSessionExecutionLocation['executionHostId']
  ) => Pick<Repo, 'rewindCheckpoints'> | undefined
  getRepo?: (repoId: string) => Pick<Repo, 'rewindCheckpoints'> | undefined
}

/** Extracts the owning project/repo ID for git worktrees and folder projects; null for standalone folders or floating chats. */
export function resolveRewindCheckpointRepoId(
  location: Pick<AgentSessionExecutionLocation, 'workspaceId'> | null | undefined
): string | null {
  const rawWorkspaceId = location?.workspaceId
  if (!rawWorkspaceId) {
    return null
  }
  const scope = parseWorkspaceKey(rawWorkspaceId)
  if (scope?.type === 'folder') {
    return null
  }
  const worktreeId = normalizeWorkspaceSessionKeyToWorkspaceId(rawWorkspaceId)
  const repoId = splitWorktreeId(worktreeId)?.repoId.trim()
  return repoId ? repoId : null
}

type RewindCheckpointSettingsChangeStore = {
  onStateWritten?: (listener: (dirtyDomains: readonly string[] | undefined) => void) => () => void
  onSettingsChanged?: (listener: (updates: Partial<GlobalSettings>) => void) => () => void
}

const REWIND_CHECKPOINT_SETTINGS_DOMAINS = new Set(['settings', 'repos', 'projects'])

/** Resolves effective pre-turn Git rewind checkpoint capture for a session's workspace from host and project settings. */
export function resolveSessionRewindCheckpointsEnabled(
  location:
    | Pick<AgentSessionExecutionLocation, 'workspaceId' | 'executionHostId'>
    | null
    | undefined,
  store: RewindCheckpointSettingsStore
): ResolvedRewindCheckpointsEnabled {
  const repoId = resolveRewindCheckpointRepoId(location)
  const repo = repoId
    ? location?.executionHostId && store.getRepoForHost
      ? store.getRepoForHost(repoId, location.executionHostId)
      : store.getRepo?.(repoId)
    : undefined
  return resolveRepoRewindCheckpointsEnabled({
    globalEnabled: store.getSettings().nativeChatRewindCheckpoints,
    repoOverride: repo?.rewindCheckpoints
  })
}

/** Subscribes to global settings or project catalog updates that may change effective rewind checkpoints. */
export function subscribeRewindCheckpointsChanged(
  store: RewindCheckpointSettingsChangeStore,
  onChanged: () => void
): () => void {
  const unsubscribes: (() => void)[] = []
  if (store.onStateWritten) {
    unsubscribes.push(
      store.onStateWritten((dirtyDomains) => {
        if (
          dirtyDomains === undefined ||
          dirtyDomains.some((domain) => REWIND_CHECKPOINT_SETTINGS_DOMAINS.has(domain))
        ) {
          onChanged()
        }
      })
    )
  }
  if (store.onSettingsChanged) {
    unsubscribes.push(
      store.onSettingsChanged((updates) => {
        if ('nativeChatRewindCheckpoints' in updates) {
          onChanged()
        }
      })
    )
  }
  return () => {
    for (const unsubscribe of unsubscribes) {
      unsubscribe()
    }
  }
}
