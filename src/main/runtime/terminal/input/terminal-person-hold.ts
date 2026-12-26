import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentStatus } from '../../../../shared/agent-status/title/agent-title-core'
import { hookAuthority } from '../../agent-state-rules/agent-state-rules-engine'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import {
  getDisplayPromptLifecycle,
  mapExplicitAgentStateToRuntimeTerminalStatus
} from '../../workspaces/process-listing/runtime-worktree-status-projection'
import type { AgentPromptLifecycles } from './agent-prompt-lifecycles'
import type { AgentPromptPermissionGuards } from './agent-prompt-permission-guards'
import type { TerminalInputDeps } from './terminal-input-contract'
import { isCurrentFirstPartyReport } from './terminal-command-paint-record'

/** What only a person can clear that a prompt typed now would land in. */
export type TerminalPersonHold = 'agent-interactive-prompt' | 'agent-unexpected-composer-text'

type TimedStatus = { status: AgentStatus | null; updatedAt: number }

/** Whether the question a pane's agent last reported is still open. Only something newer from the
 *  pane answers it; its report going stale does not. */
function isAgentQuestionUnanswered(pane: {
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

/** The open question or unsent draft a person left in the pane, however long it has been there. */
export async function readTerminalPersonHold(
  { records, screens, agents }: Pick<TerminalInputDeps, 'records' | 'screens' | 'agents'>,
  lifecycles: AgentPromptLifecycles,
  guards: AgentPromptPermissionGuards,
  handle: string
): Promise<TerminalPersonHold | null> {
  const ptyId = agents.getTerminalAgentStatusPtyId(handle)
  const unanswered = isAgentQuestionUnanswered({
    agent: agents.getPaneAgentForTuiIdle(ptyId),
    hook: agents.getFreshExplicitAgentStatusForPty(handle, ptyId, { ignoreStaleness: true }),
    pty: records.ptysById.get(ptyId),
    title: getDisplayPromptLifecycle(
      lifecycles.get(ptyId),
      records.terminalTitles.displayClear(ptyId)
    )
  })
  if (unanswered) {
    return 'agent-interactive-prompt'
  }
  // Why not a provider's screen: the write never refuses on one, and each read is a round trip.
  if (!screens.prefersProviderSnapshot(ptyId)) {
    await screens.trustedScreens.catchUp(ptyId)
  }
  return guards.holdsUnsentDraft(ptyId) ? 'agent-unexpected-composer-text' : null
}
