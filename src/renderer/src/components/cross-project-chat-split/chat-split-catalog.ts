import type { AppState } from '@/store/types'
import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'
import {
  sameStructuredAgentSessionOwnerInputs,
  snapshotStructuredAgentSessionOwnerInputs
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { selectWorkspaceByHostTarget } from '@/store/workspaces/selection/workspace-host-target'
import { repoMatchesHostIdentity } from '@/store/repos/repo-host-identity'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import type { ChatSplitReference } from './chat-split-reference'
import {
  chatSplitTabOwner,
  createChatSplitTabMembership,
  isEligibleChatSplitTab
} from './chat-split-reference'

export type ChatSplitChoice = {
  key: string
  reference: ChatSplitReference
  project: string
  path: string
  title: string
  contentType: 'terminal' | 'agent-session'
}

export function chatSplitReferenceKey(reference: ChatSplitReference): string {
  return JSON.stringify([
    reference.executionHostId,
    reference.worktreeId,
    reference.tabId,
    reference.sessionId
  ])
}

export function createChatSplitCatalogSelector(): (state: AppState) => readonly ChatSplitChoice[] {
  let previousTabs: AppState['unifiedTabsByWorktree'] | undefined
  let previousGroups: AppState['groupsByWorktree'] | undefined
  let previousTerminals: AppState['tabsByWorktree'] | undefined
  let previousOwner: ReturnType<typeof snapshotStructuredAgentSessionOwnerInputs> | undefined
  let choices: readonly ChatSplitChoice[] = []
  return (state) => {
    if (
      previousTabs === state.unifiedTabsByWorktree &&
      previousGroups === state.groupsByWorktree &&
      previousTerminals === state.tabsByWorktree &&
      previousOwner &&
      sameStructuredAgentSessionOwnerInputs(previousOwner, state)
    ) {
      return choices
    }
    previousTabs = state.unifiedTabsByWorktree
    previousGroups = state.groupsByWorktree
    previousTerminals = state.tabsByWorktree
    previousOwner = snapshotStructuredAgentSessionOwnerInputs(state)
    const next = ownWorkspaceEntries(state.unifiedTabsByWorktree).flatMap(([worktreeId, tabs]) => {
      const membership = createChatSplitTabMembership(state, worktreeId)
      return tabs.flatMap((tab) => {
        if (tab.worktreeId !== worktreeId) {
          return []
        }
        const executionHostId = chatSplitTabOwner(state, tab)
        if (!executionHostId || !isEligibleChatSplitTab(tab, executionHostId, membership)) {
          return []
        }
        const workspace = selectWorkspaceByHostTarget(
          state,
          hostWorktreeTarget({ id: tab.worktreeId, hostId: executionHostId })
        )
        if (!workspace) {
          return []
        }
        const reference: ChatSplitReference = {
          worktreeId: tab.worktreeId,
          tabId: tab.id,
          sessionId: tab.entityId,
          executionHostId
        }
        return [
          {
            key: chatSplitReferenceKey(reference),
            reference,
            project:
              state.repos.find((repo) =>
                repoMatchesHostIdentity(repo, workspace.repoId, executionHostId)
              )?.displayName ?? workspace.displayName,
            path: workspace.path,
            title: tab.customLabel || tab.generatedLabel || tab.label,
            contentType: tab.contentType
          }
        ]
      })
    })
    if (
      next.length !== choices.length ||
      next.some((choice, index) => {
        const previous = choices[index]
        return (
          choice.key !== previous?.key ||
          choice.project !== previous.project ||
          choice.path !== previous.path ||
          choice.contentType !== previous.contentType ||
          choice.title !== previous.title
        )
      })
    ) {
      choices = next
    }
    return choices
  }
}
