import type { DirectoryAccountAgentDefinition } from '../native-chat/agent-session-wire/providers/structured-agent-definition'

export const GEMINI_APP_AGENT_ID = 'gemini-app' as const
export const GEMINI_APP_HANDLE_TRANSPORT = 'gemini-app-uia' as const
export const GEMINI_APP_WINDOWS_HELPER_BINARY = 'orca-gemini-app.exe' as const
export const GEMINI_APP_HELPER_FAILURE_MESSAGE =
  'Gemini App Windows UI Automation helper failed without a diagnostic.'

export const GEMINI_APP_STRUCTURED_AGENT: DirectoryAccountAgentDefinition = {
  agent: GEMINI_APP_AGENT_ID,
  handleTransport: GEMINI_APP_HANDLE_TRANSPORT,
  accountHomeVariable: 'ORCA_GEMINI_APP_HOME',
  instructionsEachStart: false,
  capabilities: {
    rewind: false,
    compact: false,
    threadGoal: false,
    contextUsage: false,
    imagePrompts: false,
    steering: 'queue',
    approvalEnforcement: 'orca'
  },
  restingOptions: {
    acceptsKey: () => false,
    fallbackModels: () => null,
    effortDefaultsToModel: false
  }
}
