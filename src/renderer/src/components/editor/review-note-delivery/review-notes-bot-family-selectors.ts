import { shallow } from '@/store/shallow'
import type { BotChatTreeChat } from '#shared/bots/chat-tree/bot-chat-tree'
import {
  canonicalExecutionHostId,
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  composeWorktreeHostIdentity,
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity,
  isWorktreeHostIdentity,
  type HostScopedWorktreeKey
} from '#shared/worktree/host-qualified-identity'
import type { Worktree } from '#shared/worktree/types'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import {
  resolveChatTreeWorkerHostId,
  workspaceOrcaHostId
} from '@/lib/agent-session/messaging/parent-bot-source-workspace'
import {
  findIndexedDetectedWorktrees,
  findIndexedWorktrees
} from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { selectFolderWorkspaceCopies } from '@/store/workspaces/catalog/folder-workspace-record-index'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import {
  selectLiveAgentStatusEntriesForWorktree,
  selectTerminalLayoutsForWorktree
} from '@/lib/workspace/activity/worktree-agent-row-selectors'
import {
  selectLivePtyIdsForWorktree,
  selectRuntimePaneTitlesForWorktree
} from '@/components/sidebar/workspace-card/activity/worktree-card-status-inputs'
import {
  deriveSiblingWorktreeSendTargets,
  type SiblingNotesSendAgentTarget
} from '@/lib/agent-session/messaging/bot-family-notes-send-targets'
import type { StructuredChatTabNames } from '@/runtime/native-chat/naming/structured-chat-tab-name'
import { structuredAgentSessionOwnerInputs } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import type { AppState } from '@/store/types'
import { selectKnownWorktreeById } from '@/store/workspaces/selection/known-worktree-selection'

export type SiblingTargetRow = {
  target: SiblingNotesSendAgentTarget
  dotState: 'working' | 'waiting' | 'permission' | 'idle'
}

export type ExtraWorktreeLookupState = Pick<
  AppState,
  | 'activeWorktreeId'
  | 'activeWorkspaceExecutionHostId'
  | 'worktreesByRepo'
  | 'folderWorkspaces'
  | 'detectedWorktreesByRepo'
  | 'floatingWorkspacePath'
  | 'repos'
  | 'projectGroups'
>

export type SiblingTargetsSelectorState = Pick<
  AppState,
  | 'agentStatusEpoch'
  | 'agentStatusByPaneKey'
  | 'migrationUnsupportedByPtyId'
  | 'tabsByWorktree'
  | 'unifiedTabsByWorktree'
  | 'terminalLayoutsByTabId'
  | 'ptyIdsByTabId'
  | 'runtimePaneTitlesByTabId'
  | 'repos'
  | 'settings'
  | 'worktreesByRepo'
  | 'detectedWorktreesByRepo'
  | 'folderWorkspaces'
  | 'projectGroups'
  | 'restoredRuntimeHostIdByWorkspaceSessionKey'
  | 'activeWorktreeId'
  | 'activeWorkspaceExecutionHostId'
  | 'runtimeEnvironments'
  | 'runtimeEnvironmentCatalogHydrated'
  | 'removedRuntimeEnvironmentIds'
>

/** Every host with a known workspace of this id, joined, so an unchanged answer re-renders nothing. */
export function selectKnownWorkspaceHostIdsKey(
  state: Pick<AppState, 'worktreesByRepo' | 'detectedWorktreesByRepo' | 'folderWorkspaces'>,
  worktreeId: string
): string {
  const scope = parseWorkspaceKey(worktreeId)
  const rows =
    scope?.type === 'folder'
      ? selectFolderWorkspaceCopies(state, scope.folderWorkspaceId).map((copy) => ({
          hostId: getRepoExecutionHostId(copy)
        }))
      : [
          ...findIndexedWorktrees(selectWorktreesByRepo(state), worktreeId),
          ...findIndexedDetectedWorktrees(selectDetectedWorktreesByRepo(state), worktreeId)
        ]
  return [...new Set(rows.map(workspaceOrcaHostId))].sort().join('\0')
}

/** Stable host-qualified key of running worker workspaces outside the source workspace. */
export function collectChatTreeRunningWorktreeIdentitiesKey(input: {
  chats: readonly Pick<BotChatTreeChat, 'running'>[]
  sourceWorktreeId: string
  sourceHostId?: ExecutionHostId
  botHostId?: ExecutionHostId
}): string {
  const defaultBotHostId = input.botHostId ?? LOCAL_EXECUTION_HOST_ID
  const sourceIdentity = composeWorktreeHostIdentity(
    canonicalExecutionHostId(input.sourceHostId) ?? LOCAL_EXECUTION_HOST_ID,
    input.sourceWorktreeId
  )
  const identities = new Set<HostScopedWorktreeKey>()
  for (const chat of input.chats) {
    for (const worker of chat.running) {
      if (!worker.worktreeId) {
        continue
      }
      const hostId = resolveChatTreeWorkerHostId(worker, defaultBotHostId)
      if (!hostId) {
        continue
      }
      const identity = composeWorktreeHostIdentity(hostId, worker.worktreeId)
      if (identity !== sourceIdentity) {
        identities.add(identity)
      }
    }
  }
  return [...identities].sort().join('\0')
}

export function createExtraWorktreesSelector(
  identitiesKey: string
): (state: ExtraWorktreeLookupState) => Worktree[] {
  const targets: { worktreeId: string; hostId: ExecutionHostId }[] = identitiesKey
    ? identitiesKey.split('\0').map((entry) =>
        isWorktreeHostIdentity(entry)
          ? {
              worktreeId: getWorktreeIdFromHostIdentity(entry),
              hostId: getExecutionHostIdFromWorktreeHostIdentity(entry) ?? LOCAL_EXECUTION_HOST_ID
            }
          : { worktreeId: entry, hostId: LOCAL_EXECUTION_HOST_ID }
      )
    : []
  let previous: Worktree[] = []
  return (state: ExtraWorktreeLookupState) => {
    if (targets.length === 0) {
      if (previous.length !== 0) {
        previous = []
      }
      return previous
    }
    const next = targets.flatMap(({ worktreeId, hostId }) => {
      const wt = selectKnownWorktreeById(state, worktreeId, hostId)
      return wt ? [wt] : []
    })
    if (next.length === previous.length && next.every((wt, idx) => wt === previous[idx])) {
      return previous
    }
    previous = next
    return previous
  }
}

export function createSiblingTargetsSelector(
  siblingWorktrees: readonly Worktree[],
  chatNames: StructuredChatTabNames,
  guardIds: ReadonlySet<string>
): (state: SiblingTargetsSelectorState) => SiblingTargetRow[] {
  let inputs: unknown[] = []
  let previous: SiblingTargetRow[] = []
  return (state: SiblingTargetsSelectorState) => {
    const nextInputs: unknown[] = [
      guardIds,
      state.agentStatusEpoch,
      chatNames,
      ...structuredAgentSessionOwnerInputs(state)
    ]
    for (const sibling of siblingWorktrees) {
      nextInputs.push(
        state.tabsByWorktree[sibling.id],
        state.unifiedTabsByWorktree[sibling.id],
        selectLiveAgentStatusEntriesForWorktree(state, sibling.id),
        selectTerminalLayoutsForWorktree(state, sibling.id),
        selectLivePtyIdsForWorktree(state, sibling.id),
        selectRuntimePaneTitlesForWorktree(state, sibling.id)
      )
    }
    if (shallow(inputs, nextInputs)) {
      return previous
    }
    inputs = nextInputs
    const derived = deriveSiblingWorktreeSendTargets({
      state: {
        agentStatusByPaneKey: state.agentStatusByPaneKey,
        tabsByWorktree: state.tabsByWorktree,
        unifiedTabsByWorktree: state.unifiedTabsByWorktree,
        terminalLayoutsByTabId: state.terminalLayoutsByTabId,
        ptyIdsByTabId: state.ptyIdsByTabId,
        runtimePaneTitlesByTabId: state.runtimePaneTitlesByTabId,
        sendApprovalGuardEnvironmentIds: guardIds
      },
      ownerState: state,
      siblingWorktrees,
      chatNames
    })
    const next: SiblingTargetRow[] = derived.map((target) => {
      const entry = state.agentStatusByPaneKey.get(target.paneKey)
      const dotState: SiblingTargetRow['dotState'] =
        entry?.state === 'blocked'
          ? 'permission'
          : entry?.state === 'working'
            ? 'working'
            : entry?.state === 'waiting'
              ? 'waiting'
              : 'idle'
      return { target, dotState }
    })
    if (
      next.length !== previous.length ||
      next.some(
        (row, idx) =>
          row.dotState !== previous[idx]?.dotState || !shallow(row.target, previous[idx]?.target)
      )
    ) {
      previous = next
    }
    return previous
  }
}
