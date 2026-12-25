import { createContext } from 'react'
import type { TuiAgent } from '../../../../../src/shared/agent-launch/catalog/tui-agent'
import type { StructuredAgentSessionForkSource } from '../../../../../src/shared/agent-session/lifecycle/operations/structured-agent-session-create'
import type { NativeChatMessage } from '../../../../../src/shared/native-chat/native-chat-types'
import { isRootAgentJournalItem } from '../../../../../src/shared/agent-session/journal/agent-session-journal-producer'
import type { ChatForkPreset } from '../../chat-fork/chat-fork-selection'
import {
  AGENT_SESSION_CREATE_FORK_ORIGINAL_RUNTIME_CAPABILITY,
  AGENT_SESSION_CREATE_FORK_RUNTIME_CAPABILITY
} from '../../../../../src/shared/agent-session/lifecycle/operations/agent-session-create-capabilities'
import type { StructuredAgentSessionHostCapabilityState } from '../../../../../src/shared/agent-session/capabilities/structured-agent-session-host-capability'

/** The fork a response offers: none, an empty held slot, drawn disabled, or pressable. */
export type MobileNativeChatForkOffer = 'hidden' | 'reserved' | 'disabled' | 'available'

/** Runs one fork from a response; the hook owns the single-fork-at-a-time gate around it. */
export type MobileNativeChatForkRun = (
  agent: TuiAgent,
  forkFrom: StructuredAgentSessionForkSource
) => Promise<void>

/** A copy of the chat's own history here, its transcript relayed to another host, or a recap of it. */
export type MobileNativeChatForkKind = 'copy' | 'relay' | 'recap'

/** What `/fork` did: opened a fork, waited on one already opening, or found no response to copy. */
export type MobileNativeChatForkLatestOutcome = 'started' | 'pending' | 'working' | 'none'

export type CopyTextCallback = (text: string) => void

export type MobileNativeChatFork = {
  subscribe: (listener: () => void) => () => void
  offerFor: (message: NativeChatMessage) => MobileNativeChatForkOffer
  fork: (message: NativeChatMessage) => void
  /** Forks from this response through `run`; false when it can't fork now or one is running. */
  forkWith: (
    message: NativeChatMessage,
    run: MobileNativeChatForkRun,
    kind: MobileNativeChatForkKind
  ) => boolean
  /** Whether the same agent can take a copy of this chat; a recap needs only a finished reply. */
  copyOffered: () => boolean
  /** The newest response that can fork now. */
  latestForkable: () => NativeChatMessage | undefined
  /** Whether this host can fork a chat into a new worktree. */
  worktreeForkOffered: () => boolean
  hostCapabilities: () => readonly string[] | undefined
  newChatOffer: () => 'hidden' | 'disabled' | 'available'
  startNewChatWithMessage: (message: NativeChatMessage, onCopy?: CopyTextCallback) => void
  /** Whether `/fork` is Orca's here: the host and agent confirmed they can fork, as on desktop. */
  commandOffered: () => boolean
  /** `/fork`: copies through the newest response that offers a fork, as desktop's command does. */
  forkLatest: () => MobileNativeChatForkLatestOutcome
}

/** Fixed by the row's own kind, never by support or turn state, so the meta row never shifts. */
export function mobileNativeChatRowHoldsForkSlot(message: NativeChatMessage): boolean {
  return (
    message.role === 'assistant' &&
    message.source === 'transcript' &&
    !message.agentStart &&
    isRootAgentJournalItem(message)
  )
}

/** The chat's forks plus its Fork sheet, which every fork action opens. */
/** Whether the host forks chats, and whether it forks a chat inherited from an original. */
export function mobileForkHostStates(
  hostCapabilities: readonly string[] | undefined,
  hostStatusPending: boolean
): {
  host: StructuredAgentSessionHostCapabilityState
  inheritedOriginal: StructuredAgentSessionHostCapabilityState
} {
  const state = (capability: string): StructuredAgentSessionHostCapabilityState =>
    !hostCapabilities
      ? 'unknown'
      : hostCapabilities.includes(capability)
        ? 'supported'
        : 'unsupported'
  return {
    host: state(AGENT_SESSION_CREATE_FORK_RUNTIME_CAPABILITY),
    inheritedOriginal: hostStatusPending
      ? 'unknown'
      : state(AGENT_SESSION_CREATE_FORK_ORIGINAL_RUNTIME_CAPABILITY)
  }
}

export type MobileNativeChatForkContextValue = MobileNativeChatFork & {
  openSheet: (message: NativeChatMessage, preset?: ChatForkPreset) => void
}

export const MobileNativeChatForkContext = createContext<MobileNativeChatForkContextValue | null>(
  null
)
