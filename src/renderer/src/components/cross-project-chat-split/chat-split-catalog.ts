import type { AppState } from '@/store/types'
import { ownWorkspaceValues } from '@/lib/workspace/ownership/own-workspace-entries'
import {
  sameStructuredAgentSessionOwnerInputs,
  snapshotStructuredAgentSessionOwnerInputs,
  structuredAgentSessionOwnerForTab,
  structuredAgentSessionTargetForHost
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { selectWorkspaceByHostTarget } from '@/store/workspaces/selection/workspace-host-target'
import { isStructuredTab } from '../../../../shared/agent-session/view/structured-agent-session-tab'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import type { ChatSplitReference } from './chat-split-reference'
import { resolveChatSplitTab } from './chat-split-reference'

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
    const next = ownWorkspaceValues(state.unifiedTabsByWorktree).flatMap((tabs) =>
      tabs.flatMap((tab) => {
        if (!isStructuredTab(tab) && tab.contentType !== 'terminal') {
          return []
        }
        const executionHostId = structuredAgentSessionOwnerForTab(state, tab)
        if (
          !executionHostId ||
          (isStructuredTab(tab) && !structuredAgentSessionTargetForHost(executionHostId))
        ) {
          return []
        }
        const workspace = selectWorkspaceByHostTarget(
          state,
          hostWorktreeTarget({ id: tab.worktreeId, hostId: executionHostId })
        )
        if (
          !workspace ||
          !state.groupsByWorktree[tab.worktreeId]?.some(
            (group) => group.id === tab.groupId && group.tabOrder.includes(tab.id)
          )
        ) {
          return []
        }
        const reference: ChatSplitReference = {
          worktreeId: tab.worktreeId,
          tabId: tab.id,
          sessionId: tab.entityId,
          executionHostId
        }
        const resolved = resolveChatSplitTab(state, reference)
        if (!resolved) {
          return []
        }
        return [
          {
            key: chatSplitReferenceKey(reference),
            reference,
            project:
              state.repos.find((repo) => repo.id === workspace.repoId)?.displayName ??
              workspace.displayName,
            path: workspace.path,
            title: tab.customLabel || tab.generatedLabel || tab.label,
            contentType: resolved.contentType
          }
        ]
      })
    )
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
