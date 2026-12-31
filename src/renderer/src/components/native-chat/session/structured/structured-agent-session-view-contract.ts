import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { StructuredAgentSessionLaunchView } from '../../host-access/use-native-chat-provisional-launch'
import type { NativeChatRewindHost } from '../../messages/actions/use-native-chat-rewind-host'

export type StructuredAgentSessionViewArgs = {
  sessionId: string
  target: RuntimeClientTarget
  agent: AgentType
  isVisible: boolean
  /** A room draws its own transcript without the individual chat's message rail. */
  readRailOutline?: boolean
  /** Group members share a transcript but only the addressed bot supplies composer controls. */
  readComposerOptions?: boolean
  transportEnabled?: boolean
  /** The host has published the session but its provider has not answered startup yet. */
  providerStarting?: boolean
  /** The host runs the session's provider and its start is proven. */
  providerRunning?: boolean
  /** This view started the session; only then does the stored selection name what it runs. */
  launch?: StructuredAgentSessionLaunchView
  /** Composer destination for preserved text from queued-card edits. */
  composerScopeKey?: string
  /** The chat-wide follow-up setting is Queue; otherwise mid-turn sends steer. */
  queueFollowUps?: boolean
  /** The host says a person's Stop is still ending this session's work. */
  hostStopping?: boolean
  /** The option values the host's status carries; a change re-reads the chat's options. */
  hostOptionStamp?: string
  /** Tagged provider evidence observed on an options reply. */
  onProviderObserved?: (agent: AgentType, providerSwitchedAtFence: number) => void
  /** Winning switch fence for `agent`; null when untagged or unknown. */
  providerSwitchFence?: number | null
  /** The host's rewind latch and what follows a message returned by a rewind. */
  rewind?: NativeChatRewindHost
}
