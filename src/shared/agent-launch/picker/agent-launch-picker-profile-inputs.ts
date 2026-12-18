import type { AgentLaunchInputViews } from '../choices/agent-launch-choices'
import { AGENT_PROFILE_OPTION_ID } from '../profiles/agent-profiles'

/** Strips a launch profile from option maps when the surface cannot take one. */
export function withoutAgentProfileInputs(inputs: AgentLaunchInputViews): AgentLaunchInputViews {
  const strip = (options: Readonly<Record<string, string>> | undefined) => {
    if (!options || !(AGENT_PROFILE_OPTION_ID in options)) {
      return options
    }
    const { [AGENT_PROFILE_OPTION_ID]: _profile, ...rest } = options
    return Object.keys(rest).length > 0 ? rest : undefined
  }
  const sessionOptions = strip(inputs.sessionOptions)
  const chatSessionOptions = strip(inputs.chatSessionOptions)
  const { sessionOptions: _session, chatSessionOptions: _chat, ...rest } = inputs
  return {
    ...rest,
    ...(sessionOptions ? { sessionOptions } : {}),
    ...(chatSessionOptions ? { chatSessionOptions } : {})
  }
}
