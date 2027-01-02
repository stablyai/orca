import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { isWslMoveWorktreeBlocked } from '../../../persistence/moving-wsl-projects/orchestration/wsl-move-background-backoff'
import { worktreeRowTarget } from '../../../persistence/host-qualified-worktree-meta'
import { listOtherProjectsInsideWorktree } from '../../../workspaces/removal/other-project-inside-worktree'
import type { RuntimeCommandsDeps } from '../../construction/runtime-commands-contract'
import { agentSessionPinnedLaunchDirectory } from '../../agent-session/records/agent-session-record-launch-directory'
import type { RuntimeWorkspaceFileTargets } from '../../workspaces/workspace-file-session-targets'
import { resolveRuntimeAuthorizedPath } from '../../files/chat-scratch-file-root'
import { RuntimeGitCommands } from './orca-runtime-git'
import {
  createBranchSwitchHost,
  storeBackedBranchSwitchSources
} from './runtime-branch-switch-host'

type GitCommandDeps = Pick<
  RuntimeCommandsDeps,
  'host' | 'catalog' | 'records' | 'events' | 'chatHost' | 'workspaces'
>
type GitHost = ConstructorParameters<typeof RuntimeGitCommands>[0]

export function createRuntimeGitCommands(
  deps: GitCommandDeps,
  targets: RuntimeWorkspaceFileTargets
): RuntimeGitCommands {
  const { host, chatHost } = deps
  return new RuntimeGitCommands({
    resolveRuntimeGitTarget: (selector) => targets.resolveGitTarget(selector),
    authorizePath: (path) => resolveRuntimeAuthorizedPath(path, host.requireStore()),
    getFolderDiffCatalog: () => host.requireStore(),
    getOtherProjectsInside: ({ repoId, path }) =>
      listOtherProjectsInsideWorktree(host.requireStore(), repoId, path),
    getRemoteFetches: () => deps.workspaces().remoteFetches,
    getRuntimeSettings: () => host.requireStore().getSettings(),
    getCommitMessageAgentEnvironment: () => host.accounts.getCommitMessageAgentEnvironment(),
    getStructuredAgentModelCatalog: () => chatHost.structuredAgentModelCatalog(),
    ...linkedIssueReads(deps),
    persistMaterializedPushTarget: pushTargetSave(deps),
    ...branchSwitchHost(deps)
  })
}

/** Reads past the resolver's one-second linked-issue cache, so template generation sees link/unlink immediately. */
function linkedIssueReads({
  host
}: GitCommandDeps): Pick<GitHost, 'getWorktreeLinkedIssue' | 'getWorktreeLinkedIssueMeta'> {
  return {
    getWorktreeLinkedIssue: (worktreeId) => {
      const store = host.store
      // Unreadable means unknown: undefined retains cached linkedIssue; null would suppress it.
      if (!store?.getWorktreeMeta) {
        return undefined
      }
      return store.getWorktreeMeta(worktreeId)?.linkedIssue ?? null
    },
    getWorktreeLinkedIssueMeta: (worktreeId) => {
      const store = host.store
      if (!store?.getWorktreeMeta) {
        return undefined
      }
      const meta = store.getWorktreeMeta(worktreeId)
      return meta
        ? {
            linkedIssue: meta.linkedIssue,
            linkedGitLabIssue: meta.linkedGitLabIssue,
            linkedWorkItem: meta.linkedWorkItem,
            linkedItems: meta.linkedItems
          }
        : null
    }
  }
}

/** #17828/#17842: materialized git-sync has no store; persist remoteCreated here for orphan cleanup. */
function pushTargetSave({
  host,
  catalog
}: GitCommandDeps): GitHost['persistMaterializedPushTarget'] {
  return (worktree, pushTarget) => {
    const store = host.store
    const target = store ? worktreeRowTarget(store, worktree) : undefined
    if (!store || !target || isWslMoveWorktreeBlocked(target.id, target.hostId)) {
      return
    }
    store.setWorktreeMeta(target, { pushTarget })
    catalog.invalidateResolvedWorktreeCache()
  }
}

function localChatPinnedFolder(paneKey: string): string | undefined {
  const sessionId = chatPaneKeySessionId(paneKey)
  const record = sessionId
    ? getStructuredAgentSessionHost()?.deps.store.getConversation(sessionId)
    : null
  return record?.location.executionHostId === LOCAL_EXECUTION_HOST_ID
    ? agentSessionPinnedLaunchDirectory(record)
    : undefined
}

function branchSwitchHost({
  host,
  records,
  events
}: GitCommandDeps): ReturnType<typeof createBranchSwitchHost> {
  return createBranchSwitchHost({
    getStore: () => host.store,
    readAgentRows: () => host.inputs.getAgentStatusSnapshot?.() ?? [],
    readAgentPaneRows: (paneKey) => host.inputs.getAgentStatusSnapshotForPane?.(paneKey) ?? [],
    currentAgent: (paneKey) => {
      const agent = host.inputs.getPaneAgentIdentity?.(paneKey)
      return agent && !agent.ended ? agent.status : undefined
    },
    pinnedChatFolder: localChatPinnedFolder,
    observedPane: host.inputs.readObservedAgentStatusPaneIdentity,
    ptys: () => records.ptysById.values(),
    paneOf: (pty) => records.paneOfPty(pty),
    terminalHandlesOf: (ptyId) => records.getExistingTerminalHandlesForPtyId(ptyId),
    hasSyncedTab: (tabId) => records.windowTabs.has(tabId),
    ...storeBackedBranchSwitchSources(() => host.store),
    probeProcess: (paneKey) =>
      host.inputs.checkHookAgentPresence?.(paneKey) ?? Promise.resolve(null),
    notifyBranchChanged: (repoId) => events.notifyBranchRenamed(repoId)
  })
}
