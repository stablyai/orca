import type { AppState } from '../../types'
import { getLeafIdFromPaneKey } from '../../slices/agent-status/pane-authority/agent-status-pane-key-tab-binding'
import { removePaneKeys } from '../../slices/agent-status/pane-authority/agent-status-pane-keyed-records'
import { removeTabsAttention } from '../../slices/workspace-attention/subject-attention-transitions'
import { paneKeyTabId } from '../../slices/workspace-attention/workspace-live-markers'
import { omitRecordKeys } from '../../slices/worktrees/teardown/record-key-omission'
import { omitUnverifiedPtyLossTabIds } from '../pty/terminal-unverified-pty-loss'

export type ClosedTabRecords = Pick<
  AppState,
  | 'runtimePaneTitlesByTabId'
  | 'runtimePaneTitleAuthoritativeRevisionByTabId'
  | 'lastKnownRelayPtyIdByTabId'
  | 'expandedPaneByTabId'
  | 'canExpandPaneByTabId'
  | 'unverifiedPtyLossTabIds'
  | 'pendingInitialCwdByTabId'
  | 'pendingIssueCommandSplitByTabId'
  | 'automaticAgentResumeClaimsByTabId'
  | 'nativeChatLaunchPromptByTabId'
  | 'nativeChatLaunchDraftByTabId'
  | 'cacheTimerByKey'
  | 'paneForegroundAgentByPaneKey'
  | 'lastTerminalInputAtByPaneKey'
  | 'unreadTerminalTabs'
  | 'unreadAgentCompletionPanes'
>

/** The window's records of closed terminal tabs, without them. Unchanged records keep their reference. */
export function omitClosedTabRecords(
  s: ClosedTabRecords,
  tabIds: ReadonlySet<string>,
  /** Panes that moved to another tab, whose records are still to follow them. */
  movedLeafIds?: ReadonlySet<string>
): ClosedTabRecords {
  const omitByTabId = <T>(record: Record<string, T>): Record<string, T> =>
    omitRecordKeys(record, tabIds)
  const omitByPaneKey = <T>(record: Record<string, T>): Record<string, T> =>
    removePaneKeys(
      record,
      new Set(
        Object.keys(record).filter(
          (key) =>
            tabIds.has(paneKeyTabId(key) ?? '') &&
            !movedLeafIds?.has(getLeafIdFromPaneKey(key) ?? '')
        )
      )
    )
  return {
    runtimePaneTitlesByTabId: omitByTabId(s.runtimePaneTitlesByTabId),
    runtimePaneTitleAuthoritativeRevisionByTabId: omitByTabId(
      s.runtimePaneTitleAuthoritativeRevisionByTabId
    ),
    lastKnownRelayPtyIdByTabId: omitByTabId(s.lastKnownRelayPtyIdByTabId),
    expandedPaneByTabId: omitByTabId(s.expandedPaneByTabId),
    canExpandPaneByTabId: omitByTabId(s.canExpandPaneByTabId),
    unverifiedPtyLossTabIds: omitUnverifiedPtyLossTabIds(s.unverifiedPtyLossTabIds, tabIds),
    pendingInitialCwdByTabId: omitByTabId(s.pendingInitialCwdByTabId),
    pendingIssueCommandSplitByTabId: omitByTabId(s.pendingIssueCommandSplitByTabId),
    automaticAgentResumeClaimsByTabId: omitByTabId(s.automaticAgentResumeClaimsByTabId),
    nativeChatLaunchPromptByTabId: omitByTabId(s.nativeChatLaunchPromptByTabId),
    nativeChatLaunchDraftByTabId: omitByTabId(s.nativeChatLaunchDraftByTabId),
    cacheTimerByKey: omitByPaneKey(s.cacheTimerByKey),
    paneForegroundAgentByPaneKey: omitByPaneKey(s.paneForegroundAgentByPaneKey),
    lastTerminalInputAtByPaneKey: omitByPaneKey(s.lastTerminalInputAtByPaneKey),
    ...removeTabsAttention(s, tabIds)
  }
}
