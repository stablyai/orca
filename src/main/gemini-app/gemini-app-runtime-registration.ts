import type {
  StructuredAgentAdapterContext,
  StructuredAgentRuntimeAdapter,
  StructuredAgentRuntimeRegistration
} from '../runtime/agent-session/installation/structured-agent-runtime-registration-types'
import { GEMINI_APP_RUNTIME_METADATA } from './gemini-app-runtime-metadata'
import { GeminiAppSessionAdapter } from './gemini-app-session-adapter'

function createGeminiAppAdapter(context: StructuredAgentAdapterContext): StructuredAgentRuntimeAdapter {
  return new GeminiAppSessionAdapter({
    hostId: context.deps.hostId,
    logger: context.deps.logger
  })
}

export const GEMINI_APP_RUNTIME_REGISTRATION: StructuredAgentRuntimeRegistration = Object.assign(
  GEMINI_APP_RUNTIME_METADATA,
  { createAdapter: createGeminiAppAdapter }
)
