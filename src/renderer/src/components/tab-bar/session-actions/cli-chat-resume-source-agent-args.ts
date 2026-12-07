import { useAppStore } from '@/store'
import { getLaunchConfigForEntry } from '@/store/slices/agent-status/launch-config/agent-status-launch-config'
import { structuredAgentSessionHostSupports } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-support'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { STRUCTURED_AGENT_SESSION_SOURCE_TERMINAL_ARGS_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { RESUME_SOURCE_AGENT_ARGS_MAX_CHARS } from '../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-resume-params'
import type { CliChatResumeSource } from './cli-chat-resume-source'

/** Read before the close drops the pane's launch record; hand-typed shell flags are never recorded. */
export async function cliChatResumeSourceAgentArgs(
  target: RuntimeClientTarget,
  source: CliChatResumeSource
): Promise<string | undefined> {
  const state = useAppStore.getState()
  const entry = state.agentStatusByPaneKey.get(source.paneKey)
  const agentArgs =
    entry?.providerSession?.id === source.providerSessionId
      ? getLaunchConfigForEntry(state, entry)?.agentArgs.trim()
      : undefined
  return agentArgs &&
    agentArgs.length <= RESUME_SOURCE_AGENT_ARGS_MAX_CHARS &&
    (await structuredAgentSessionHostSupports(
      target,
      STRUCTURED_AGENT_SESSION_SOURCE_TERMINAL_ARGS_RUNTIME_CAPABILITY
    ))
    ? agentArgs
    : undefined
}
