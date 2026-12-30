import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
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
import type { NativeChatFind } from './use-native-chat-find'
import { nativeChatFindIsSettled, type NativeChatHostFind } from './native-chat-host-find'

/** A local call through the subscription channel, whose unsubscribe aborts the host's work. */
async function findLocally(
  params: RpcSendParams<'agentSession.find'>,
  signal: AbortSignal
): Promise<NativeChatFindResult> {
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
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the subscription above asked agentSession.find.
    return unwrapRuntimeRpcResult(response) as RpcResultByMethod['agentSession.find']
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
      open: NativeChatHostFind['openAt']
      shown: boolean
      endIsFixed: boolean
      returnToLive: () => void
    }
  },
  { isOpen: isFindOpen, query }: Pick<NativeChatFind, 'isOpen' | 'query'>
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
  // Verification of an older host must retry the search, even if both requests omit the flag.
  const unknown = isFindOpen && variants === 'unknown' && turkishI === 'unknown'
  const foldSearchVariants: NativeChatFindInput['foldSearchVariants'] | false | null = unknown
    ? null
    : turkishI === 'supported'
      ? 'turkish-i'
      : variants === 'supported'
  const search = useCallback(
    (input: NativeChatFindInput, signal: AbortSignal): Promise<NativeChatFindResult> => {
      const params = { sessionId, ...input, ...(foldSearchVariants && { foldSearchVariants }) }
      return target.kind === 'local'
        ? findLocally(params, signal)
        : waitForPromiseWithSignal(
            callStructuredAgentSession(target, 'agentSession.find', params, {
              signal
            }),
            signal
          )
    },
    [foldSearchVariants, sessionId, target]
  )
  const [response, setResponse] = useState<{
    search: typeof search
    available: boolean
    forQuery?: string
  }>()
  const setHostAvailable = useCallback(
    (available: boolean, forQuery?: string) => {
      if (foldSearchVariants !== 'turkish-i') {
        setResponse((last) =>
          last?.search === search && last.available === available && last.forQuery === forQuery
            ? last
            : { search, available, forQuery }
        )
      }
    },
    [foldSearchVariants, search]
  )
  const answered =
    response?.search === search && (response.forQuery === undefined || response.forQuery === query)
  const localFallback = !isFindOpen || (answered ? !response.available : unknown)
  const drawnMode = localFallback ? 'turkish-i' : (foldSearchVariants ?? false)
  const { journalItems: items, liveJournalItems: liveItems } = chat
  const { open: openAt, returnToLive, shown, endIsFixed } = chat.historyWindow
  return useMemo(
    () => ({
      search,
      localFallback,
      setHostAvailable,
      foldSearchVariants: drawnMode,
      items,
      liveItems,
      windowEnd: shown ? items.findLast(nativeChatFindIsSettled)?.itemId : undefined,
      windowEndIsFixed: endIsFixed,
      openAt,
      returnToLive
    }),
    [
      drawnMode,
      endIsFixed,
      items,
      liveItems,
      localFallback,
      openAt,
      returnToLive,
      search,
      setHostAvailable,
      shown
    ]
  )
}
