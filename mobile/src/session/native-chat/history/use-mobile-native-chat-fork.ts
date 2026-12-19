import { terminalForkTurnEnd } from '../../../../../src/shared/native-chat/terminal-fork-point'
import type { MobileWorktreeForkMode } from '../../mobile-structured-chat-worktree-fork'
import { mobileForkSupport, mobileTerminalForkPoints } from './mobile-native-chat-fork-points'
import { createContext, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { AgentSessionOptionsResult } from '../../../../../src/shared/agent-session/options/protocol/agent-session-options-result'
import {
  AGENT_SESSION_CREATE_FORK_RUNTIME_CAPABILITY,
  AGENT_SESSION_CREATE_FORK_ORIGINAL_RUNTIME_CAPABILITY
} from '../../../../../src/shared/agent-session/lifecycle/operations/agent-session-create-capabilities'
import { latestAgentSessionContextClearSequence } from '../../../../../src/shared/agent-session/conversation-context/agent-session-context-clear'
import { isTuiAgent } from '../../../../../src/shared/agent-launch/catalog/tui-agent-config'
import type { TuiAgent } from '../../../../../src/shared/agent-launch/catalog/tui-agent'
import type { StructuredAgentSessionForkSource } from '../../../../../src/shared/agent-session/lifecycle/operations/structured-agent-session-create'
import type { StructuredAgentSessionHostCapabilityState } from '../../../../../src/shared/agent-session/capabilities/structured-agent-session-host-capability'
import {
  nativeChatForkInventory,
  nativeChatForkSupport,
  nativeChatRowOffersFork
} from '../../../../../src/shared/native-chat/transcript/turns/native-chat-fork-offer'
import type { NativeChatMessage } from '../../../../../src/shared/native-chat/native-chat-types'
import { isRootAgentJournalItem } from '../../../../../src/shared/agent-session/journal/agent-session-journal-producer'
import {
  nativeChatTurnMembership,
  type NativeChatTurnJournal
} from '../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-membership'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { useMobileRegisteredAgent } from '../agent-session/use-mobile-registered-agent'

/** The fork a response offers: none, an empty held slot, drawn disabled, or pressable. */
export type MobileNativeChatForkOffer = 'hidden' | 'reserved' | 'disabled' | 'available'

/** What `/fork` did: opened a fork, waited on one already opening, or found no response to copy. */
export type MobileNativeChatForkLatestOutcome = 'started' | 'pending' | 'working' | 'none'

type CopyTextCallback = (text: string) => void

export type MobileNativeChatFork = {
  subscribe: (listener: () => void) => () => void
  offerFor: (message: NativeChatMessage) => MobileNativeChatForkOffer
  fork: (message: NativeChatMessage) => void
  /** Whether this host can fork a chat into a new worktree. */
  worktreeForkOffered: () => boolean
  forkToWorktree: (message: NativeChatMessage, mode?: MobileWorktreeForkMode) => void
  /** Forks the newest response that can fork into a new worktree; false when none can. */
  forkLatestToWorktree: (mode?: MobileWorktreeForkMode) => boolean
  /** Whether a response here can fork as a background subagent (never a terminal chat's). */
  subagentForkOffered: () => boolean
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

export const MobileNativeChatForkContext = createContext<MobileNativeChatFork | null>(null)

export function useMobileNativeChatFork(input: {
  client: RpcClient | null
  hostCapabilities: readonly string[] | undefined
  hostStatusPending: boolean
  agent: string | null
  sessionId: string | null
  messages: readonly NativeChatMessage[]
  turnJournal: NativeChatTurnJournal | null
  agentWorking: boolean
  /** The chat's options read on its installed agent; the host's own discovery owns it. */
  sessionForkSupport: AgentSessionOptionsResult['forkSupport']
  createFork: (agent: TuiAgent, forkFrom: StructuredAgentSessionForkSource) => Promise<void>
  /** A terminal chat: forks cut its own transcript on the host, offered on each finished reply. */
  terminal?: boolean
  createWorktreeFork: (
    agent: TuiAgent,
    forkFrom: StructuredAgentSessionForkSource,
    mode: MobileWorktreeForkMode
  ) => Promise<void>
  createNewChat: (
    agent: TuiAgent,
    message: NativeChatMessage,
    onCopy?: CopyTextCallback
  ) => Promise<void>
}): MobileNativeChatFork {
  const host: StructuredAgentSessionHostCapabilityState = !input.hostCapabilities
    ? 'unknown'
    : input.hostCapabilities.includes(AGENT_SESSION_CREATE_FORK_RUNTIME_CAPABILITY)
      ? 'supported'
      : 'unsupported'
  const inheritedOriginal: StructuredAgentSessionHostCapabilityState =
    !input.hostCapabilities || input.hostStatusPending
      ? 'unknown'
      : input.hostCapabilities.includes(AGENT_SESSION_CREATE_FORK_ORIGINAL_RUNTIME_CAPABILITY)
        ? 'supported'
        : 'unsupported'
  const registered = useMobileRegisteredAgent(input.client, host === 'supported', input.agent)
  const support = useMemo(
    () => nativeChatForkSupport(host, registered, input.sessionForkSupport, inheritedOriginal),
    [host, registered, input.sessionForkSupport, inheritedOriginal]
  )
  const { messages, turnJournal, agentWorking, sessionId, agent, createFork, createWorktreeFork } =
    input
  const { client, createNewChat } = input
  const turns = useMemo(() => {
    const membership = nativeChatTurnMembership(messages, turnJournal)
    const keyById = new Map(
      messages.map((message, index) => [message.id, membership.turnKeys[index]])
    )
    return {
      keyById,
      liveTurnKey: membership.liveTurnKey,
      latestTurnKey: membership.turnKeys.findLast((key) => key !== undefined)
    }
  }, [messages, turnJournal])
  const contextFloorSequence = latestAgentSessionContextClearSequence(turnJournal?.items ?? [])
  // The sheet's row is a display projection; only one naming the agent's own message forks.
  const { forkableItemIds, inheritedThroughSequence } = useMemo(
    () => nativeChatForkInventory(turnJournal?.items ?? []),
    [turnJournal]
  )
  const terminal = input.terminal === true
  const { terminalForkSupported, worktreeForkSupported, subagentForkSupported } = mobileForkSupport(
    input.hostCapabilities,
    terminal
  )
  const terminalForkPoints = useMemo(
    () => mobileTerminalForkPoints(messages, agentWorking),
    [agentWorking, messages]
  )
  // Reserved at the press, before any await, so a second press never starts a second fork.
  const inFlight = useRef(false)
  const [pending, setPending] = useState(false)
  const offerFor = useCallback(
    (message: NativeChatMessage): MobileNativeChatForkOffer => {
      if (!mobileNativeChatRowHoldsForkSlot(message)) {
        return 'hidden'
      }
      if (terminal) {
        return !terminalForkSupported || !sessionId || agent !== 'claude'
          ? 'hidden'
          : !terminalForkPoints.has(message.id)
            ? 'reserved'
            : pending
              ? 'disabled'
              : 'available'
      }
      const turnKey = turns.keyById.get(message.id)
      const offered =
        !!sessionId &&
        isTuiAgent(agent ?? '') &&
        nativeChatRowOffersFork(
          {
            message,
            inSubagentSection: false,
            turnWorking: agentWorking && (turnKey === undefined || turnKey === turns.liveTurnKey),
            inLatestTurn: turnKey !== undefined && turnKey === turns.latestTurnKey
          },
          { support, contextFloorSequence, forkableItemIds, inheritedThroughSequence }
        )
      return !offered
        ? 'reserved'
        : pending || support.kind === 'unknown'
          ? 'disabled'
          : 'available'
    },
    [
      agent,
      agentWorking,
      contextFloorSequence,
      forkableItemIds,
      inheritedThroughSequence,
      pending,
      sessionId,
      support,
      terminal,
      terminalForkPoints,
      terminalForkSupported,
      turns
    ]
  )
  const runLaunch = useCallback((task: () => Promise<void>) => {
    inFlight.current = true
    setPending(true)
    void task().finally(() => {
      inFlight.current = false
      setPending(false)
    })
  }, [])
  const start = useCallback(
    (message: NativeChatMessage, create: typeof createFork): boolean => {
      if (
        inFlight.current ||
        offerFor(message) !== 'available' ||
        !sessionId ||
        !agent ||
        !isTuiAgent(agent)
      ) {
        return false
      }
      // A terminal fork copies the reply's whole turn, tool work after its last text included.
      const throughItemId = terminal
        ? (terminalForkTurnEnd(messages, message.id) ?? message.id)
        : message.id
      runLaunch(() => create(agent, { sessionId, throughItemId }))
      return true
    },
    [agent, messages, offerFor, runLaunch, sessionId, terminal]
  )
  const fork = useCallback(
    (message: NativeChatMessage) => void start(message, createFork),
    [createFork, start]
  )
  const forkToWorktree = useCallback(
    (message: NativeChatMessage, mode: MobileWorktreeForkMode = 'worktree') => {
      if (worktreeForkSupported) {
        start(message, (forkAgent, forkFrom) => createWorktreeFork(forkAgent, forkFrom, mode))
      }
    },
    [createWorktreeFork, start, worktreeForkSupported]
  )
  const forkLatestToWorktree = useCallback(
    (mode: MobileWorktreeForkMode = 'worktree'): boolean => {
      const message = messages.findLast((candidate) => offerFor(candidate) === 'available')
      return (
        worktreeForkSupported &&
        !!message &&
        start(message, (forkAgent, forkFrom) => createWorktreeFork(forkAgent, forkFrom, mode))
      )
    },
    [createWorktreeFork, messages, offerFor, start, worktreeForkSupported]
  )
  const startNewChatWithMessage = useCallback(
    (message: NativeChatMessage, onCopy?: CopyTextCallback) => {
      if (!inFlight.current && client && agent && isTuiAgent(agent)) {
        runLaunch(() => createNewChat(agent, message, onCopy))
      }
    },
    [agent, client, createNewChat, runLaunch]
  )
  const commandOffered = useCallback(
    () => support.kind === 'known' && !!sessionId && isTuiAgent(agent ?? ''),
    [agent, sessionId, support]
  )
  const forkLatest = useCallback((): MobileNativeChatForkLatestOutcome => {
    if (inFlight.current) {
      return 'pending'
    }
    const through = messages.findLast((message) => offerFor(message) === 'available')
    if (!through) {
      return agentWorking ? 'working' : 'none'
    }
    fork(through)
    return 'started'
  }, [agentWorking, fork, messages, offerFor])
  // One stable value: each button re-renders only when its own offer changes, not on every
  // streamed revision of the transcript.
  const current = useMemo(
    () => ({
      offerFor,
      fork,
      newChatOffer: (): 'hidden' | 'disabled' | 'available' =>
        !client || !agent || !isTuiAgent(agent) ? 'hidden' : pending ? 'disabled' : 'available',
      startNewChatWithMessage,
      commandOffered,
      forkLatest,
      forkToWorktree,
      forkLatestToWorktree,
      worktreeForkSupported,
      subagentForkSupported
    }),
    [
      agent,
      client,
      commandOffered,
      fork,
      forkLatest,
      forkLatestToWorktree,
      forkToWorktree,
      input.hostCapabilities,
      offerFor,
      pending,
      startNewChatWithMessage,
      subagentForkSupported,
      worktreeForkSupported
    ]
  )
  const latest = useRef(current)
  const listeners = useRef(new Set<() => void>())
  useLayoutEffect(() => {
    latest.current = current
    for (const listener of listeners.current) {
      listener()
    }
  }, [current])
  return useMemo(
    () => ({
      subscribe: (listener) => {
        listeners.current.add(listener)
        return () => listeners.current.delete(listener)
      },
      offerFor: (message) => latest.current.offerFor(message),
      fork: (message) => latest.current.fork(message),
      newChatOffer: () => latest.current.newChatOffer(),
      startNewChatWithMessage: (m, onCopy) => latest.current.startNewChatWithMessage(m, onCopy),
      commandOffered: () => latest.current.commandOffered(),
      forkLatest: () => latest.current.forkLatest(),
      worktreeForkOffered: () => latest.current.worktreeForkSupported,
      forkToWorktree: (message, mode) => latest.current.forkToWorktree(message, mode),
      forkLatestToWorktree: (mode) => latest.current.forkLatestToWorktree(mode),
      subagentForkOffered: () => latest.current.subagentForkSupported
    }),
    []
  )
}
