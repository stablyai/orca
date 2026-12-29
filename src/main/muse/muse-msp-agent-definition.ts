// Structured agent definition for Muse Code over native MSP (`muse serve`).

import type { DirectoryAccountAgentDefinition } from '../native-chat/agent-session-wire/providers/structured-agent-definition'
import { isMuseMspOptionKey } from './msp/msp-options'
import { MUSE_MSP_HANDLE_TRANSPORT } from './msp/msp-session'

export const MUSE_MSP_AGENT: DirectoryAccountAgentDefinition = {
  agent: 'muse',
  handleTransport: MUSE_MSP_HANDLE_TRANSPORT,
  accountHomeVariable: 'XDG_DATA_HOME',
  // SessionConfig.developerPrompt is sent on both session/start and session/resume.
  instructionsEachStart: true,
  // Muse starts its own reporting turn when background tasks/workflows finish.
  wakesOnBackgroundExit: 'fallback',
  capabilities: {
    rewind: true,
    portableRewind: true,
    fork: 'checkpoint',
    compact: true,
    compactInstructions: true,
    mcpServers: true,
    threadGoal: true,
    contextUsage: true,
    imagePrompts: true,
    steering: 'inject',
    approvalEnforcement: 'provider'
  },
  restingOptions: {
    acceptsKey: isMuseMspOptionKey,
    fallbackModels: () => null,
    effortDefaultsToModel: false
  }
}
