// The conversation a mirrored pane offers its host on a user open (#9827). Only a record saved for
// this pane on this host goes, and none once this client saw the agent exit: the host retired its
// own record then, and must not revive it from ours.

import {
  paneResumeHintFromRecord,
  type PaneResumeHint
} from '../../../../../../shared/agent-session/lifecycle/resume/pane-resume-hint'
import type { SleepingAgentSessionRecord } from '../../../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { PaneForegroundAgentEntry } from '@/store/slices/agent-status/pane-authority/pane-foreground-agent'
import { isWslHookRelayConnectionId } from '../../../../../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import { parseExecutionHostId } from '../../../../../../shared/execution-host/execution-host'

export type MirroredPane = {
  paneKey: string
  tabId: string
  worktreeId: string
  /** The pane's worktree connection; null or undefined when the host is not an SSH target. */
  connectionId: string | null | undefined
  /** The pane's resolved execution host (`runtime:wsl%3A<distro>` for a WSL host). */
  executionHostId: string | null | undefined
}

/** The record was saved on the pane's own host. A WSL host stamps its rows with its relay's
 *  `wsl:<distro>`, which names the runtime host `wsl:<distro>` (distro lowercased); any other
 *  stamp is an SSH target's connection, or none for the host the pane's connection names. */
function recordOnPaneHost(connectionId: string | null, pane: MirroredPane): boolean {
  if (connectionId !== null && isWslHookRelayConnectionId(connectionId)) {
    const host = parseExecutionHostId(pane.executionHostId)
    return (
      host?.kind === 'runtime' &&
      (pane.connectionId ?? null) === null &&
      host.environmentId === connectionId.trim().toLowerCase()
    )
  }
  return connectionId === (pane.connectionId ?? null)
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
    !recordOnPaneHost(record.connectionId ?? null, pane)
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
