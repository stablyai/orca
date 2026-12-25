import { retireSleepRecordInMain } from '@/lib/agent-session/resume/sleep-record-retirement'
import type { SleepingAgentSessionRecord } from '../../../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { PtyConnectResult } from '../../pty-transport/pty-transport-types'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

/** A bound start spends the record it resumed; an unverifiable refusal keeps it for a later try. */
export function settleStartedSweptRecord(
  session: Pick<ConnectPanePtySession, 'worktreeConnectionId' | 'keepPaneResumeHandle'>,
  record: SleepingAgentSessionRecord | undefined,
  result: PtyConnectResult | null
): void {
  if (!record || result?.agentResumeRefused === 'unverifiable') {
    return
  }
  // Main seeds a local pane's resume identity at start, but an SSH pane has none until its first hook.
  if (
    session.worktreeConnectionId &&
    !result?.agentResumeRefused &&
    !result?.agentResumeUnavailable &&
    !result?.exitedBeforeAttach
  ) {
    session.keepPaneResumeHandle(null)
    return
  }
  retireSleepRecordInMain(record)
}
