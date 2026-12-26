import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  terminalForkReplyIds,
  terminalForkTurnEnd
} from '../../../../../src/shared/native-chat/terminal-fork-point'
import { AI_VAULT_TERMINAL_FORK_CUT_CAPABILITY } from '../../../../../src/shared/ai-vault/resume/ai-vault-resume-preparation'
import type { AgentSessionOptionsResult } from '../../../../../src/shared/agent-session/options/protocol/agent-session-options-result'
import { AGENT_SESSION_CREATE_FORK_WORKTREE_RUNTIME_CAPABILITY } from '../../../../../src/shared/agent-session/lifecycle/operations/agent-session-create-capabilities'
import { latestAgentSessionContextClearSequence } from '../../../../../src/shared/agent-session/conversation-context/agent-session-context-clear'
import {
  projectionBesideStreamedText,
  rowsBesideStreamedText
} from '../../../../../src/shared/agent-session/view/structured-agent-session-streamed-text-rows'
import { isTuiAgent } from '../../../../../src/shared/agent-launch/catalog/tui-agent-config'
import type { TuiAgent } from '../../../../../src/shared/agent-launch/catalog/tui-agent'
import type { StructuredAgentSessionForkSource } from '../../../../../src/shared/agent-session/lifecycle/operations/structured-agent-session-create'
import {
  nativeChatForkInventory,
  nativeChatForkSupport,
  nativeChatRowOffersFork,
  NATIVE_CHAT_RECAP_FORK_SUPPORT
} from '../../../../../src/shared/native-chat/transcript/turns/native-chat-fork-offer'
import type { NativeChatMessage } from '../../../../../src/shared/native-chat/native-chat-types'
import {
  mobileForkHostStates,
  mobileNativeChatRowHoldsForkSlot,
  type CopyTextCallback,
  type MobileNativeChatFork,
  type MobileNativeChatForkKind,
  type MobileNativeChatForkLatestOutcome,
  type MobileNativeChatForkOffer,
  type MobileNativeChatForkRun
} from './mobile-native-chat-fork-contract'
import {
  nativeChatTurnMembership,
  type NativeChatTurnJournal
} from '../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-membership'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { useMobileRegisteredAgent } from '../agent-session/use-mobile-registered-agent'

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
  createNewChat: (
    agent: TuiAgent,
    message: NativeChatMessage,
    onCopy?: CopyTextCallback
  ) => Promise<void>
}): MobileNativeChatFork {
  const { host, inheritedOriginal } = mobileForkHostStates(
    input.hostCapabilities,
    input.hostStatusPending
  )
  const registered = useMobileRegisteredAgent(input.client, host === 'supported', input.agent)
  const support = useMemo(
    () => nativeChatForkSupport(host, registered, input.sessionForkSupport, inheritedOriginal),
    [host, registered, input.sessionForkSupport, inheritedOriginal]
  )
  const worktreeForkSupported =
    input.hostCapabilities?.includes(AGENT_SESSION_CREATE_FORK_WORKTREE_RUNTIME_CAPABILITY) ===
      true &&
    (input.terminal !== true ||
      input.hostCapabilities.includes(AI_VAULT_TERMINAL_FORK_CUT_CAPABILITY))
  const { messages, turnJournal, agentWorking, sessionId, agent, createFork } = input
  const { client, createNewChat } = input
  // A streamed text change leaves turn identity, forkable rows and the /clear boundary intact.
  const structure = projectionBesideStreamedText(messages)
  const items = turnJournal && rowsBesideStreamedText(turnJournal.items)
  const { submissions, latestTurn, working } = turnJournal ?? {}
  // nativeChatRowOffersFork only uses turn keys to exclude live replies or require the latest turn.
  const needsTurnKeys = agentWorking || (support.kind === 'known' && support.fork === 'tip')
  const turns = useMemo(() => {
    if (!needsTurnKeys || !items?.length || !submissions) {
      return null
    }
    const membership = nativeChatTurnMembership(structure, {
      items,
      submissions,
      latestTurn,
      working
    })
    const keyById = new Map<string, string | undefined>()
    structure.forEach((message, index) => {
      keyById.set(message.id, membership.turnKeys[index])
    })
    return {
      keyById,
      liveTurnKey: membership.liveTurnKey,
      latestTurnKey: membership.turnKeys.findLast((key) => key !== undefined)
    }
  }, [items, submissions, latestTurn, working, structure, needsTurnKeys])
  const { forkableItemIds, inheritedThroughSequence, contextFloorSequence } = useMemo(
    () => ({
      ...nativeChatForkInventory(items ?? []),
      contextFloorSequence: latestAgentSessionContextClearSequence(items ?? [])
    }),
    [items]
  )
  const terminal = input.terminal === true
  // Copying a terminal chat cuts Claude's transcript on the host; a recap needs neither.
  const copyOffered = terminal
    ? agent === 'claude' &&
      input.hostCapabilities?.includes(AI_VAULT_TERMINAL_FORK_CUT_CAPABILITY) === true
    : support.kind !== 'none'
  // A terminal chat has no session journal: a reply ends where the next message is yours.
  const terminalForkPoints = useMemo(
    () => terminalForkReplyIds(messages, agentWorking),
    [agentWorking, messages]
  )
  // Reserved at the press, before any await, so a second press never starts a second fork.
  const inFlight = useRef(false)
  const [pending, setPending] = useState(false)
  const offerOf = useCallback(
    (message: NativeChatMessage, kind: MobileNativeChatForkKind): MobileNativeChatForkOffer => {
      if (!mobileNativeChatRowHoldsForkSlot(message)) {
        return 'hidden'
      }
      if (terminal) {
        return !sessionId || !isTuiAgent(agent ?? '')
          ? 'hidden'
          : !terminalForkPoints.has(message.id)
            ? 'reserved'
            : pending
              ? 'disabled'
              : 'available'
      }
      const turnKey = turns?.keyById.get(message.id)
      const rowSupport = kind === 'copy' ? support : NATIVE_CHAT_RECAP_FORK_SUPPORT
      const offered =
        !!sessionId &&
        isTuiAgent(agent ?? '') &&
        nativeChatRowOffersFork(
          {
            message,
            inSubagentSection: false,
            turnWorking: agentWorking && (turnKey === undefined || turnKey === turns?.liveTurnKey),
            inLatestTurn: turnKey !== undefined && turnKey === turns?.latestTurnKey
          },
          { support: rowSupport, contextFloorSequence, forkableItemIds, inheritedThroughSequence }
        )
      return !offered
        ? 'reserved'
        : pending || rowSupport.kind === 'unknown'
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
      turns
    ]
  )
  // Every fork action opens the sheet: a chat that can't be copied still offers a recap.
  const offerFor = useCallback(
    (message: NativeChatMessage): MobileNativeChatForkOffer =>
      offerOf(message, support.kind === 'none' ? 'recap' : 'copy'),
    [offerOf, support.kind]
  )
  // A run reports its own failures; a throw past it must still release the gate.
  const runLaunch = useCallback((task: () => Promise<void>) => {
    inFlight.current = true
    setPending(true)
    void Promise.resolve()
      .then(task)
      .catch(() => undefined)
      .finally(() => {
        inFlight.current = false
        setPending(false)
      })
  }, [])
  const start = useCallback(
    (
      message: NativeChatMessage,
      create: MobileNativeChatForkRun,
      kind: MobileNativeChatForkKind
    ): boolean => {
      if (
        (kind === 'copy' && !copyOffered) ||
        inFlight.current ||
        offerOf(message, kind) !== 'available' ||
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
    [agent, copyOffered, messages, offerOf, runLaunch, sessionId, terminal]
  )
  const fork = useCallback(
    (message: NativeChatMessage) => void start(message, createFork, 'copy'),
    [createFork, start]
  )
  const latestForkable = useCallback(
    () => messages.findLast((candidate) => offerFor(candidate) === 'available'),
    [messages, offerFor]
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
    const through = latestForkable()
    if (!through) {
      return agentWorking ? 'working' : 'none'
    }
    fork(through)
    return 'started'
  }, [agentWorking, fork, latestForkable])
  // One stable value: each button re-renders only when its own offer changes, not on every
  // streamed revision of the transcript.
  const current = useMemo(
    () => ({
      offerFor,
      fork,
      start,
      latestForkable,
      worktreeForkSupported,
      copyOffered,
      newChatOffer: (): 'hidden' | 'disabled' | 'available' =>
        !client || !agent || !isTuiAgent(agent) ? 'hidden' : pending ? 'disabled' : 'available',
      startNewChatWithMessage,
      commandOffered,
      forkLatest,
      hostCapabilities: input.hostCapabilities
    }),
    [
      agent,
      client,
      commandOffered,
      copyOffered,
      fork,
      forkLatest,
      input.hostCapabilities,
      latestForkable,
      offerFor,
      pending,
      start,
      startNewChatWithMessage,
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
      forkWith: (message, run, kind) => latest.current.start(message, run, kind),
      copyOffered: () => latest.current.copyOffered,
      latestForkable: () => latest.current.latestForkable(),
      worktreeForkOffered: () => latest.current.worktreeForkSupported,
      hostCapabilities: () => latest.current.hostCapabilities,
      newChatOffer: () => latest.current.newChatOffer(),
      startNewChatWithMessage: (m, onCopy) => latest.current.startNewChatWithMessage(m, onCopy),
      commandOffered: () => latest.current.commandOffered(),
      forkLatest: () => latest.current.forkLatest()
    }),
    []
  )
}
