// The conversation a mirrored pane offers its host on a user open (#9827). Only a record saved for
// this pane on this host goes, and none once this client saw the agent exit: the host retired its
// own record then, and must not revive it from ours.

import {
  paneResumeHintFromRecord,
  type PaneResumeHint
} from '../../../../../../shared/agent-session/lifecycle/resume/pane-resume-hint'
import type { SleepingAgentSessionRecord } from '../../../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { PaneForegroundAgentEntry } from '@/store/slices/agent-status/pane-authority/pane-foreground-agent'

export type MirroredPane = {
  paneKey: string
  tabId: string
  worktreeId: string
  /** The pane's worktree connection; null or undefined when the host is not an SSH target. */
  connectionId: string | null | undefined
}

export function mirroredPaneResumeHint(
  saved: { paneKey: string; record: SleepingAgentSessionRecord } | null,
  pane: MirroredPane,
  foregroundByPaneKey: Readonly<Record<string, PaneForegroundAgentEntry>>
): PaneResumeHint | undefined {
  if (!saved) {
    return undefined
  }
  const { record } = saved
  if (
    record.worktreeId !== pane.worktreeId ||
    (record.tabId !== undefined && record.tabId !== pane.tabId) ||
    (record.connectionId ?? null) !== (pane.connectionId ?? null)
  ) {
    return undefined
  }
  // Why shellForeground: it is process-grade exit evidence (OSC 133;D), unlike a title change.
  if (
    foregroundByPaneKey[pane.paneKey]?.shellForeground ||
    foregroundByPaneKey[saved.paneKey]?.shellForeground
  ) {
    return undefined
  }
  return paneResumeHintFromRecord(record)
}
