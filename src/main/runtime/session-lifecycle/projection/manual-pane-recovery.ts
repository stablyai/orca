import type { WorktreeSleepResumeCapture } from '../../terminal/stop/worktree-sleep-resume-records'
import type { PaneRestartSession } from './restart-agent-pane-types'
import { launchStatement } from '../../terminal/launch/launch-evidence'
import { isResumableTuiAgent } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { agentProviderSessionsEqual } from '../../../../shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
// A detached pane can have exact adapter evidence but no hook row left to capture.
export function retainManualResume(
  capture: WorktreeSleepResumeCapture | null,
  pty: RuntimePtyWorktreeRecord,
  paneKey: string,
  { agent, providerSession }: PaneRestartSession
): boolean {
  const entry = capture?.get(pty.ptyId)
  if (
    !entry ||
    entry.retiredPaneKeys.includes(paneKey) ||
    !providerSession ||
    !isResumableTuiAgent(agent)
  ) {
    return false
  }
  const record = entry.records.find((row) => row.paneKey === paneKey)
  if (record) {
    return (
      record.agent === agent &&
      agentProviderSessionsEqual(agent, providerSession, record.providerSession)
    )
  }
  entry.launchUnknown = launchStatement(pty, agent) === undefined
  const now = Date.now()
  entry.records.push({
    paneKey,
    worktreeId: pty.worktreeId,
    agent,
    providerSession,
    state: 'done',
    prompt: '',
    capturedAt: now,
    updatedAt: now,
    connectionId: null,
    origin: 'worktree-sleep',
    restoreOnTabOpenOnly: true,
    launchConfig: pty.launchConfig ?? undefined
  })
  return true
}

export function paneStartRejected(error: unknown, uncommittedMove: boolean) {
  if (!(error instanceof Error)) {
    return false
  }
  if (['tab_not_found', 'terminal_split_source_not_found'].includes(error.message)) {
    return true
  }
  return (
    uncommittedMove &&
    ([
      'pane_restart_resume_unavailable',
      'pane_restart_superseded',
      'pane_restart_account_changed'
    ].includes(error.message) ||
      /^(?:spawn )?(?:ENOENT|EACCES|ENOEXEC)$/.test(error.message) ||
      ('code' in error && ['ENOENT', 'EACCES', 'ENOEXEC'].includes(String(error.code))))
  )
}
