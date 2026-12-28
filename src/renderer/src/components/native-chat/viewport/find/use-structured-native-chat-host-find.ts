import { useCallback, useMemo, useState } from 'react'
import { waitForPromiseWithSignal } from '../../../../../../shared/concurrency/abort-signal-reason'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type {
  NativeChatFindInput,
  NativeChatFindResult
} from '../../../../../../shared/native-chat/find/native-chat-session-find'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { RuntimeRpcResponse } from '../../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { unwrapRuntimeRpcResult } from '@/runtime/rpc/calls/runtime-rpc-result'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import {
  AGENT_SESSION_FIND_SEARCH_VARIANTS_RUNTIME_CAPABILITY,
  AGENT_SESSION_FIND_TURKISH_I_RUNTIME_CAPABILITY
} from '../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type { NativeChatHostFind } from './native-chat-host-find'

/** A local call through the subscription channel, whose unsubscribe aborts the host's work. */
async function findLocally(params: unknown, signal: AbortSignal): Promise<NativeChatFindResult> {
  const reply = Promise.withResolvers<RuntimeRpcResponse<unknown>>()
  const subscription = window.api.runtime.subscribe(
    { method: 'agentSession.find', params },
    reply.resolve
  )
  try {
    const response = await waitForPromiseWithSignal(
      subscription.then(() => reply.promise),
      signal
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: agentSession.find answers NativeChatFindResult.
    return unwrapRuntimeRpcResult(response) as NativeChatFindResult
  } finally {
    void subscription.then((stream) => stream.unsubscribe()).catch(() => {})
  }
}

/** Find over a structured chat's stored history, on the host that keeps its journal. */
export function useStructuredNativeChatHostFind(
  target: RuntimeClientTarget,
  sessionId: string,
  chat: {
    journalItems: readonly AgentJournalRenderItem[]
    liveJournalItems: readonly AgentJournalRenderItem[]
    historyWindow: {
      open: (sequence: number, signal?: AbortSignal) => Promise<boolean>
      returnToLive: () => void
    }
  },
  isFindOpen: boolean
): NativeChatHostFind {
  // Connection lifecycle owns host status; read it only while Find is open so mounted chats issue no probes.
  const host = isFindOpen ? target : null
  const variants = useStructuredAgentSessionHostCapabilityState(
    host,
    AGENT_SESSION_FIND_SEARCH_VARIANTS_RUNTIME_CAPABILITY,
    true
  )
  const turkishI = useStructuredAgentSessionHostCapabilityState(
    host,
    AGENT_SESSION_FIND_TURKISH_I_RUNTIME_CAPABILITY,
    true
  )
  const foldSearchVariants: NativeChatHostFind['foldSearchVariants'] =
    turkishI === 'supported' ? 'turkish-i' : variants === 'supported'
  const unknown = isFindOpen && variants === 'unknown' && turkishI === 'unknown'
  const [answered, setAnswered] = useState<NativeChatHostFind['search'] | null>(null)
  const search = useCallback(
    function find(input: NativeChatFindInput, signal: AbortSignal): Promise<NativeChatFindResult> {
      const params = { sessionId, ...input, ...(foldSearchVariants && { foldSearchVariants }) }
      const reply =
        target.kind === 'local'
          ? findLocally(params, signal)
          : waitForPromiseWithSignal(
              callStructuredAgentSession<NativeChatFindResult>(
                target,
                'agentSession.find',
                params,
                {
                  signal
                }
              ),
              signal
            )
      if (unknown) {
        // Use local matching offline. Only a full count needs the legacy highlights.
        const settle = (response: typeof find | null): void => {
          if (!signal.aborted && (!response || !input.firstOnly)) {
            setAnswered(() => response)
          }
        }
        void reply.then(
          () => settle(find),
          () => settle(null)
        )
      }
      return reply
    },
    [foldSearchVariants, sessionId, target, unknown]
  )
  const drawnMode: NativeChatHostFind['foldSearchVariants'] =
    !isFindOpen || (unknown && answered !== search) ? 'turkish-i' : foldSearchVariants
  const { journalItems: items, liveJournalItems: liveItems } = chat
  const { open: openAt, returnToLive } = chat.historyWindow
  return useMemo(
    () => ({ search, foldSearchVariants: drawnMode, items, liveItems, openAt, returnToLive }),
    [drawnMode, items, liveItems, openAt, returnToLive, search]
  )
}
