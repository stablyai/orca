import { AI_VAULT_TERMINAL_FORK_CUT_CAPABILITY } from '../../../../../src/shared/ai-vault/resume/ai-vault-resume-preparation'
import {
  AGENT_SESSION_CREATE_FORK_ORIGINAL_RUNTIME_CAPABILITY,
  AGENT_SESSION_CREATE_FORK_RUNTIME_CAPABILITY,
  AGENT_SESSION_CREATE_FORK_WORKTREE_RUNTIME_CAPABILITY
} from '../../../../../src/shared/agent-session/lifecycle/operations/agent-session-create-capabilities'
import type { StructuredAgentSessionHostCapabilityState } from '../../../../../src/shared/agent-session/capabilities/structured-agent-session-host-capability'
import type { NativeChatMessage } from '../../../../../src/shared/native-chat/native-chat-types'
import { opensTerminalForkTurn } from '../../../../../src/shared/native-chat/terminal-fork-point'
import {
  nativeChatTurnMembership,
  type NativeChatTurnJournal
} from '../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-membership'
import { mobileSubagentForkAvailable } from '../../mobile-structured-chat-worktree-fork'

/** What this host can fork: a terminal chat's cut transcript, a chat into a new worktree (a terminal
 *  chat's only with that cut), and a background subagent (a terminal fork can't take its task). */
export function mobileForkSupport(
  hostCapabilities: readonly string[] | undefined,
  terminal: boolean
): {
  terminalForkSupported: boolean
  worktreeForkSupported: boolean
  subagentForkSupported: boolean
} {
  const cuts = hostCapabilities?.includes(AI_VAULT_TERMINAL_FORK_CUT_CAPABILITY) === true
  const worktreeForkSupported =
    hostCapabilities?.includes(AGENT_SESSION_CREATE_FORK_WORKTREE_RUNTIME_CAPABILITY) === true &&
    (!terminal || cuts)
  return {
    terminalForkSupported: terminal && cuts,
    worktreeForkSupported,
    subagentForkSupported:
      worktreeForkSupported && !terminal && mobileSubagentForkAvailable(hostCapabilities)
  }
}

/** A terminal chat has no session journal: a turn's last reply forks once the next turn opens,
 *  or once the agent stops; tool rows may trail it. */
export function mobileTerminalForkPoints(
  messages: readonly NativeChatMessage[],
  agentWorking: boolean
): Set<string> {
  const ids = new Set<string>()
  messages.forEach((message, index) => {
    if (message.role !== 'assistant' || message.source !== 'transcript' || message.agentStart) {
      return
    }
    let after = index + 1
    while (messages[after]?.role === 'tool') {
      after += 1
    }
    const next = messages[after]
    if (next ? opensTerminalForkTurn(next) : !agentWorking) {
      ids.add(message.id)
    }
  })
  return ids
}

/** Each row's turn key, the live turn's, and the latest turn's. */
export function mobileNativeChatTurnKeys(
  messages: readonly NativeChatMessage[],
  journal: NativeChatTurnJournal
): {
  keyById: Map<string, string | undefined>
  liveTurnKey: string | undefined
  latestTurnKey: string | undefined
} {
  const membership = nativeChatTurnMembership(messages, journal)
  const keyById = new Map<string, string | undefined>()
  messages.forEach((message, index) => {
    keyById.set(message.id, membership.turnKeys[index])
  })
  return {
    keyById,
    liveTurnKey: membership.liveTurnKey,
    latestTurnKey: membership.turnKeys.findLast((key) => key !== undefined)
  }
}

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
