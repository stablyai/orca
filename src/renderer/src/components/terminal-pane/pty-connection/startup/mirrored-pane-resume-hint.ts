// The conversation a mirrored pane offers its host on a user open (#9827). An agent this client saw
// exit offers none: its host retired its own record then, and must not revive it from ours.

import {
  paneResumeHintFromRecord,
  type PaneResumeHint
} from '../../../../../../shared/agent-session/lifecycle/resume/pane-resume-hint'
import type { SleepingAgentSessionRecord } from '../../../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { PaneForegroundAgentEntry } from '@/store/slices/agent-status/pane-authority/pane-foreground-agent'

export function mirroredPaneResumeHint(
  saved: { paneKey: string; record: SleepingAgentSessionRecord } | null,
  paneKey: string,
  foregroundByPaneKey: Readonly<Record<string, PaneForegroundAgentEntry>>
): PaneResumeHint | undefined {
  if (!saved) {
    return undefined
  }
  // Why shellForeground: it is process-grade exit evidence (OSC 133;D), unlike a title change.
  if (
    foregroundByPaneKey[paneKey]?.shellForeground ||
    foregroundByPaneKey[saved.paneKey]?.shellForeground
  ) {
    return undefined
  }
  return paneResumeHintFromRecord(saved.record)
}
