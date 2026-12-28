import type { StructuredAgentSessionProviderOpenResult } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-provider-open-contract'
import type { ClaudeInitObservation, ClaudeInitProof } from './claude-structured-init-proof'
import type { ClaudeExternalAuthSettingsSnapshot } from './claude-external-auth'
import type { prepareClaudeStructuredSessionAcquisitionOptions } from '../launch/claude-structured-session-acquisition-options'

export type ClaudeOpenFacts = Pick<StructuredAgentSessionProviderOpenResult, 'reportedOptions'>

export type ClaudeStartupReport = {
  type: 'options-reported'
} & ClaudeOpenFacts

export type ClaudeInitializeFacts = {
  init: ClaudeInitObservation | null
  initProof: ClaudeInitProof
  initialization: unknown
  settingsAuthSnapshot?: ClaudeExternalAuthSettingsSnapshot | null
  resumesTranscript: boolean
  requestTimeoutMs: number | undefined
}

export type ClaudeStartupFacts = ClaudeInitializeFacts & {
  settings: unknown
  prepared: ReturnType<typeof prepareClaudeStructuredSessionAcquisitionOptions>
}
