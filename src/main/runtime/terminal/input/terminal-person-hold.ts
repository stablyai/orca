import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentStatus } from '../../../../shared/agent-status/title/agent-title-core'
import { hookAuthority } from '../../agent-state-rules/agent-state-rules-engine'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { mapExplicitAgentStateToRuntimeTerminalStatus } from '../../workspaces/process-listing/runtime-worktree-status-projection'
import { isCurrentFirstPartyReport } from './terminal-command-paint-record'

/** What only a person can clear that a prompt typed now would land in. */
export type TerminalPersonHold = 'agent-interactive-prompt' | 'agent-unexpected-composer-text'

type TimedStatus = { status: AgentStatus | null; updatedAt: number }

/** Whether the question a pane's agent last reported is still open. Only something newer from the
 *  pane answers it; its report going stale does not. */
export function isAgentQuestionUnanswered(pane: {
  agent: TuiAgent | null
  /** The pane's last hook status, whatever its age. */
  hook: TimedStatus | null
  pty: RuntimePtyWorktreeRecord | undefined
  title: TimedStatus | null | undefined
}): boolean {
  const { hook, pty, title } = pane
  const report = pty?.lastExplicitAgentStatus
  const printed =
    report && isCurrentFirstPartyReport(pty, report)
      ? {
          status: mapExplicitAgentStateToRuntimeTerminalStatus(report.state),
          updatedAt: report.updatedAt
        }
      : null
  const latest = hook && printed && printed.updatedAt > hook.updatedAt ? printed : (hook ?? printed)
  if (latest?.status !== 'permission') {
    return false
  }
  // Why: agents that print or fully report their turns say when a question ends, and may retitle under it.
  if (printed?.status === 'permission' || hookAuthority(pane.agent) === 'authoritative') {
    return true
  }
  return !title?.status || title.status === 'permission' || title.updatedAt <= latest.updatedAt
}
