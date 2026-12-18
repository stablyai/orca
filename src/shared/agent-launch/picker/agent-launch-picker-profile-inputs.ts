import type { AgentLaunchInputViews } from '../choices/agent-launch-choices'
import { AGENT_PROFILE_OPTION_ID } from '../profiles/agent-profiles'
import {
  CODEX_PROFILE_HOME_BINDING_OPTION_ID,
  CODEX_PROFILE_SESSION_OPTION_ID
} from '../startup/codex-profile'
import type { AgentPickerDraft } from './agent-launch-picker'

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

/** A launch's inputs with the draft's Codex profile, which the choice projections do not carry. */
export function withAgentPickerCodexProfile(
  draft: AgentPickerDraft,
  inputs: AgentLaunchInputViews
): AgentLaunchInputViews {
  if (!draft.codexProfile || draft.agent !== 'codex') {
    return inputs
  }
  const profileOptions = {
    [CODEX_PROFILE_SESSION_OPTION_ID]: draft.codexProfile,
    ...(draft.codexProfileHomeBinding
      ? { [CODEX_PROFILE_HOME_BINDING_OPTION_ID]: draft.codexProfileHomeBinding }
      : {})
  }
  return {
    ...inputs,
    sessionOptions: { ...inputs.sessionOptions, ...profileOptions },
    // A chat launch reads these in place of sessionOptions when they are present.
    ...(inputs.chatSessionOptions
      ? { chatSessionOptions: { ...inputs.chatSessionOptions, ...profileOptions } }
      : {})
  }
}
