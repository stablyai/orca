import { useEffect, useMemo, useState } from 'react'
import { useAppStoreEntry, useAppStoreFields } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { selectSendApprovalGuardEnvironmentIds } from '@/runtime/hosts/capabilities/send-approval-guard-hosts'
import { useRuntimeStatusesViewSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { shallow, useShallow } from '@/store/shallow'
import {
  selectLiveAgentStatusEntriesForWorktree,
  selectTerminalLayoutsForWorktree
} from '@/lib/workspace/activity/worktree-agent-row-selectors'
import {
  selectRuntimePaneTitlesForWorktree,
  selectLivePtyIdsForWorktree
} from '@/components/sidebar/workspace-card/activity/worktree-card-status-inputs'
import { selectKnownWorktreeById } from '@/store/workspaces/selection/known-worktree-selection'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import {
  currentWindowKey,
  splitWindowsElsewhere,
  useWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { ownerWindowKeyOfWorkspace } from '@/lib/workspace/ownership/window-ownership-snapshot-queries'
import { useWorktreeStructuredChatTabNames } from '@/runtime/native-chat/naming/structured-chat-name-observation'
import {
  deriveNotesSendAgentTargets,
  type NotesSendAgentTarget
} from '@/lib/agent-session/messaging/notes-send-agent-targets'
import { useWorktreeAgentRows } from '@/components/sidebar/workspace-card/activity/useWorktreeAgentRows'
import type { CrossWindowNotesSendTarget } from '#shared/window-ownership/window-ownership-contracts'
import {
  orderSendTargetsByWorktreeAgentRows,
  type OrderedSendTarget
} from './review-notes-send-target-order'

const WORKTREE_FIELDS = [
  'activeWorktreeId',
  'activeWorkspaceExecutionHostId',
  'detectedWorktreesByRepo',
  'floatingWorkspacePath',
  'folderWorkspaces',
  'projectGroups',
  'repos',
  'worktreesByRepo'
] as const
type NotesSendTargetsState = Pick<
  AppState,
  | 'agentStatusByPaneKey'
  | 'agentStatusEpoch'
  | 'migrationUnsupportedByPtyId'
  | 'ptyIdsByTabId'
  | 'runtimePaneTitlesByTabId'
  | 'tabsByWorktree'
  | 'terminalLayoutsByTabId'
  | 'unifiedTabsByWorktree'
>

function createNotesSendTargetsSelector(
  worktreeId: string,
  chatNames: ReturnType<typeof useWorktreeStructuredChatTabNames>,
  sendApprovalGuardEnvironmentIds: ReadonlySet<string>
) {
  let inputs: unknown[] = []
  let previous: NotesSendAgentTarget[] = []
  return (state: NotesSendTargetsState) => {
    const nextInputs = [
      state.tabsByWorktree[worktreeId],
      state.unifiedTabsByWorktree[worktreeId],
      selectLiveAgentStatusEntriesForWorktree(state, worktreeId),
      selectTerminalLayoutsForWorktree(state, worktreeId),
      selectLivePtyIdsForWorktree(state, worktreeId),
      selectRuntimePaneTitlesForWorktree(state, worktreeId),
      state.agentStatusEpoch
    ]
    if (shallow(inputs, nextInputs)) {
      return previous
    }
    inputs = nextInputs
    // A narrow projection: only the fields target derivation reads, with the view's guard set.
    const next = deriveNotesSendAgentTargets(
      {
        agentStatusByPaneKey: state.agentStatusByPaneKey,
        tabsByWorktree: state.tabsByWorktree,
        unifiedTabsByWorktree: state.unifiedTabsByWorktree,
        terminalLayoutsByTabId: state.terminalLayoutsByTabId,
        ptyIdsByTabId: state.ptyIdsByTabId,
        runtimePaneTitlesByTabId: state.runtimePaneTitlesByTabId,
        sendApprovalGuardEnvironmentIds
      },
      worktreeId,
      chatNames
    )
    if (
      next.length !== previous.length ||
      next.some((target, i) => !shallow(target, previous[i]))
    ) {
      previous = next
    }
    return previous
  }
}

/** One workspace's agents that notes can go to, in its agent-row order. */
export function useNotesSendTargets(worktreeId: string): OrderedSendTarget[] {
  const agentRows = useWorktreeAgentRows(worktreeId)
  const worktree = useAppStoreFields(
    WORKTREE_FIELDS,
    useShallow((state) => {
      const row = selectKnownWorktreeById(state, worktreeId)
      return row
        ? {
            id: row.id,
            hostId: row.hostId,
            runtimeOwnerEnvironmentId: row.runtimeOwnerEnvironmentId
          }
        : null
    })
  )
  const tabsKey = useAppStoreEntry('unifiedTabsByWorktree', worktreeId)
  const chatNames = useWorktreeStructuredChatTabNames(worktree, tabsKey, true)
  const sendApprovalGuardEnvironmentIds = useRuntimeStatusesViewSelector(
    selectSendApprovalGuardEnvironmentIds
  )
  const selectTargets = useMemo(
    () => createNotesSendTargetsSelector(worktreeId, chatNames, sendApprovalGuardEnvironmentIds),
    [worktreeId, chatNames, sendApprovalGuardEnvironmentIds]
  )
  const sendTargets = useAppStoreFields(
    [
      'agentStatusByPaneKey',
      'agentStatusEpoch',
      'migrationUnsupportedByPtyId',
      'ptyIdsByTabId',
      'runtimePaneTitlesByTabId',
      'tabsByWorktree',
      'terminalLayoutsByTabId',
      'unifiedTabsByWorktree'
    ],
    selectTargets
  )
  return useMemo(
    () => orderSendTargetsByWorktreeAgentRows(sendTargets, agentRows),
    [agentRows, sendTargets]
  )
}

const EMPTY_CROSS_WINDOW_TARGETS: readonly CrossWindowNotesSendTarget[] = []

/** Active sessions of `worktreeId` hosted in sibling windows when the workspace is split across windows. */
export function useCrossWindowNotesSendTargets(
  worktreeId: string
): readonly CrossWindowNotesSendTarget[] {
  const ownershipSnapshot = useWindowOwnershipSnapshot()
  const executionHostId = useAppStoreFields(workspaceOwnerKeys, (state) =>
    getExecutionHostIdForWorktree(state, worktreeId)
  )
  const listNotesSendTargets =
    typeof window !== 'undefined' ? window.api?.ownership?.listNotesSendTargets : undefined
  const hasSiblingWindows =
    ownerWindowKeyOfWorkspace(worktreeId, executionHostId, ownershipSnapshot) !==
      currentWindowKey() ||
    splitWindowsElsewhere(worktreeId, executionHostId, ownershipSnapshot).length > 0
  const requestKey = `${executionHostId}\0${worktreeId}`
  const [result, setResult] = useState<{
    key: string
    targets: readonly CrossWindowNotesSendTarget[]
  }>({ key: '', targets: EMPTY_CROSS_WINDOW_TARGETS })

  useEffect(() => {
    if (!hasSiblingWindows || !listNotesSendTargets) {
      return
    }
    let cancelled = false
    void listNotesSendTargets({ hostId: executionHostId, workspaceKey: worktreeId })
      .then((next) => {
        if (!cancelled) {
          setResult({ key: requestKey, targets: next })
        }
      })
      .catch(() => {
        if (!cancelled) {
          setResult({ key: requestKey, targets: EMPTY_CROSS_WINDOW_TARGETS })
        }
      })
    return () => {
      cancelled = true
    }
  }, [
    executionHostId,
    hasSiblingWindows,
    listNotesSendTargets,
    ownershipSnapshot,
    requestKey,
    worktreeId
  ])

  return hasSiblingWindows && result.key === requestKey
    ? result.targets
    : EMPTY_CROSS_WINDOW_TARGETS
}
