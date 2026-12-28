import { useEffect, useMemo, useState } from 'react'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { OtherWindowTabOverview } from '#shared/window-ownership/window-ownership-contracts'
import { useAppStoreEntry, useAppStoreFields } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import {
  isTabWindow,
  useWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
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
import { useWorktreeStructuredChatTabNames } from '@/runtime/native-chat/naming/structured-chat-name-observation'
import {
  deriveNotesSendAgentTargets,
  type NotesSendAgentTarget
} from '@/lib/agent-session/messaging/notes-send-agent-targets'
import { deriveOtherWindowNotesSendTargets } from '@/lib/agent-session/messaging/other-window-notes-send-targets'
import { useWorktreeAgentRows } from '@/components/sidebar/workspace-card/activity/useWorktreeAgentRows'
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
  const ownershipSnapshot = useWindowOwnershipSnapshot()
  const hasSplitWorkspaces =
    ownershipSnapshot.splitByWorkspace !== undefined &&
    Object.keys(ownershipSnapshot.splitByWorkspace).length > 0
  const shouldQueryOtherWindows = hasSplitWorkspaces || isTabWindow()
  const splitRequestKey = shouldQueryOtherWindows
    ? `${worktreeId}\0${JSON.stringify(ownershipSnapshot.splitByWorkspace ?? null)}`
    : null
  const [otherWindowData, setOtherWindowData] = useState<{
    requestKey: string
    tabs: readonly OtherWindowTabOverview[]
    statuses: readonly AgentStatusIpcPayload[]
  } | null>(null)

  useEffect(() => {
    if (!splitRequestKey) {
      return
    }
    const listOtherWindowTabs =
      typeof window !== 'undefined' ? window.api?.ownership?.listOtherWindowTabs : undefined
    if (!listOtherWindowTabs) {
      return
    }
    const getStatusSnapshot =
      typeof window !== 'undefined' ? window.api?.agentStatus?.getSnapshot : undefined
    let cancelled = false
    void Promise.all([
      listOtherWindowTabs().catch(() => []),
      getStatusSnapshot ? getStatusSnapshot().catch(() => []) : Promise.resolve([])
    ]).then(([tabs, statuses]) => {
      if (!cancelled) {
        setOtherWindowData({
          requestKey: splitRequestKey,
          tabs: Array.isArray(tabs) ? tabs : [],
          statuses: Array.isArray(statuses) ? statuses : []
        })
      }
    })
    return () => {
      cancelled = true
    }
  }, [splitRequestKey])

  const allTargets = useMemo(() => {
    if (!splitRequestKey || otherWindowData?.requestKey !== splitRequestKey) {
      return sendTargets
    }
    const extra = deriveOtherWindowNotesSendTargets({
      worktreeId,
      otherWindowTabs: otherWindowData.tabs,
      statusSnapshot: otherWindowData.statuses,
      localPaneKeys: new Set(sendTargets.map((target) => target.paneKey)),
      localTabIds: new Set(sendTargets.map((target) => target.tabId))
    })
    return extra.length > 0 ? [...sendTargets, ...extra] : sendTargets
  }, [otherWindowData, sendTargets, splitRequestKey, worktreeId])

  return useMemo(
    () => orderSendTargetsByWorktreeAgentRows(allTargets, agentRows),
    [agentRows, allTargets]
  )
}
