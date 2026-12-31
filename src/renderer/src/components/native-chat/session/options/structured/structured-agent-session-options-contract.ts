import type {
  CaptureStructuredAgentSessionPresentation,
  StructuredAgentSessionMutate
} from '../../structured/writes/use-structured-agent-session-mutate'
import type { StructuredAgentSessionLaunchView } from '../../../host-access/use-native-chat-provisional-launch'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'

export type StructuredAgentSessionOptionsArgs = {
  agent: AgentType
  sessionId: string
  target: RuntimeClientTarget
  transportEnabled: boolean
  isVisible: boolean
  providerVisible: boolean
  providerStarting?: boolean
  providerRunning?: boolean
  hostOptionStamp?: string
  onProviderObserved?: (agent: AgentType, providerSwitchedAtFence: number) => void
  providerSwitchFence?: number | null
  fence: number | null
  turnId: string | null
  /** The chat has a turn or a send: its value picks keep the remembered new-chat model. */
  hasTurn?: boolean
  unloadedTurnRevisions: number | undefined
  capturePresentation?: CaptureStructuredAgentSessionPresentation
  mutate: StructuredAgentSessionMutate
  launch?: StructuredAgentSessionLaunchView
}
