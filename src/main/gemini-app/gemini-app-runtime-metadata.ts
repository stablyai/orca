import { join } from 'node:path'
import { agentSessionAccountHome } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { StructuredAgentRuntimeMetadata } from '../runtime/agent-session/installation/structured-agent-runtime-registration-types'
import {
  GEMINI_APP_STRUCTURED_AGENT
} from './gemini-app-agent-definition'
import { supportsGeminiAppWindowsLocation } from './gemini-app-session-adapter'

export const GEMINI_APP_RUNTIME_METADATA: StructuredAgentRuntimeMetadata = {
  definition: GEMINI_APP_STRUCTURED_AGENT,
  modelCatalog: () => ({
    kind: 'unavailable',
    reason: 'Choose the model in Gemini App.'
  }),
  transcriptImport: null,
  sessionHistory: {
    rowAgents: [],
    rowSessionId: (link) => link.handle.nativeId,
    parseResumeArgs: () => null
  },
  supportsLocation: supportsGeminiAppWindowsLocation,
  resolveAccountHome: async (_request, services) =>
    agentSessionAccountHome(GEMINI_APP_STRUCTURED_AGENT, join(services.stateDirectory, 'gemini-app'))
}
