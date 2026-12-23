import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import {
  hasRecordedResumeLaunchRecipe,
  resolveResumeLaunchRecipe
} from '../../../../shared/agent-launch/choices/resume-launch-recipe'
import {
  normalizeAgentProviderSession,
  type AgentProviderSessionMetadata,
  type SleepingAgentLaunchConfig,
  type SleepingAgentSessionRecord
} from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { agentProviderSessionsEqual } from '../../../../shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'

/** The source pane's note on this host, else the unrecorded rule; never current settings or client Arguments. */
export function resolveSavedRestoreLaunchRecipe(args: {
  agent: TuiAgent
  providerSession: AgentProviderSessionMetadata
  /** The source pane's record and latest status on this host. */
  record: SleepingAgentSessionRecord | undefined
  liveRow: AgentStatusIpcPayload | undefined
}): { recipe: SleepingAgentLaunchConfig; hasRecordedLaunchConfig: boolean } {
  const { agent } = args
  const sameSession = (session: AgentProviderSessionMetadata | null | undefined) =>
    session && agentProviderSessionsEqual(agent, session, args.providerSession) ? session : null
  const recorded =
    args.record?.agent === agent && sameSession(args.record.providerSession)
      ? args.record
      : undefined
  if (recorded?.launchConfig) {
    return {
      recipe: resolveResumeLaunchRecipe(recorded.launchConfig, agent, recorded.providerSession),
      hasRecordedLaunchConfig: true
    }
  }
  const live =
    args.liveRow?.agentType === agent
      ? sameSession(normalizeAgentProviderSession(args.liveRow.providerSession))
      : null
  const recipe = resolveResumeLaunchRecipe(undefined, agent, live ?? recorded?.providerSession)
  return {
    recipe,
    hasRecordedLaunchConfig: hasRecordedResumeLaunchRecipe(undefined, recipe)
  }
}
