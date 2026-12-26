import type { AgentSessionModelOption } from '../../../shared/agent-session/options/model-catalog/agent-session-model-option'

export type AcpAdvertisedEfforts = Pick<
  AgentSessionModelOption,
  | 'efforts'
  | 'chatEfforts'
  | 'effortsKnown'
  | 'defaultEffort'
  | 'declaredDefaultEffort'
  | 'levelVariants'
  | 'contextWindows'
  | 'defaultContextWindow'
>
