import { useCallback, useEffect, useRef } from 'react'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { useStructuredAgentSessionHold } from './use-structured-agent-session-hold'
import { useStructuredAgentSessionMutate } from './writes/use-structured-agent-session-mutate'
import { useStructuredAgentSessionRead } from './read/use-structured-agent-session-read'
import { getStructuredAgentSessionPendingSends } from '@/lib/agent-session/messaging/structured-agent-session-pending-sends'

export function useStructuredAgentSessionTransport(args: {
  sessionId: string
  target: RuntimeClientTarget
  isVisible: boolean
  enabled: boolean
  /** False while its host has nothing of the chat to read; sends still go. */
  readable: boolean
  agentName?: string
  holdsStreamedReply?: boolean
}) {
  const { agentName, enabled, isVisible, readable, sessionId, target } = args
  const providerVisible = isVisible && enabled
  const readVisible = providerVisible && readable
  useStructuredAgentSessionHold({
    sessionId,
    target,
    surface: 'desktop-chat',
    enabled: readVisible
  })
  // A send waits on the cursor every revision moves, so nothing is held until it settles.
  const nothingPending = useCallback(
    () => getStructuredAgentSessionPendingSends(sessionId).length === 0,
    [sessionId]
  )
  // A message sent from here is settled by its own reply, so a hidden pane reads nothing.
  const read = useStructuredAgentSessionRead({
    sessionId,
    target,
    isVisible: readVisible,
    showsReplyText: true,
    ...(args.holdsStreamedReply ? { mayHoldReply: nothingPending } : {})
  })
  const stateRef = useRef(read.state)
  const mutation = useStructuredAgentSessionMutate({
    sessionId,
    target,
    stateRef,
    enabled,
    ...(agentName ? { agentName } : {})
  })
  useEffect(() => {
    stateRef.current = read.state
  }, [read.state])
  return { ...read, ...mutation, providerVisible, readVisible, stateRef }
}
