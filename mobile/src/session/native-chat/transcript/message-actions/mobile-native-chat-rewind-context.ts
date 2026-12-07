import { createContext } from 'react'
import type {
  AgentSessionRewindNotice,
  AgentSessionRewindSurface
} from '../../../../../../src/shared/agent-session/lifecycle/rewind/agent-session-rewind-request'

/** Why Rewind is unavailable when the chat has no rewind surface (legacy Codex, old host, unsupported, etc.). */
export type MobileNativeChatRewindUnavailable =
  | { kind: 'host-update' }
  | { kind: 'notice'; notice: AgentSessionRewindNotice }

/** The chat's rewind, apart from row props so its changes redraw only the rewind buttons. */
export const MobileNativeChatRewindContext = createContext<AgentSessionRewindSurface | undefined>(
  undefined
)

export const MobileNativeChatRewindUnavailableContext =
  createContext<MobileNativeChatRewindUnavailable | null>(null)
