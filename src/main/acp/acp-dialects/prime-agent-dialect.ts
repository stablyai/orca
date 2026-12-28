import type { AcpDialect } from './acp-dialect'
import { ACP_EXTENSION_SESSION_STEERING } from './acp-steering-dialect'

export const PRIME_AGENT_ACP_DIALECT: AcpDialect = {
  // Prime Agent advertises `_meta.steering.supported` and serves `_session/steering`; older
  // releases lack the advertisement and stay queue-only.
  sessionSteering: { ...ACP_EXTENSION_SESSION_STEERING, live: true },
  // Session/new reports thought_level only for the running model; probe the others when picked.
  probesModelEfforts: 'on-demand'
}
