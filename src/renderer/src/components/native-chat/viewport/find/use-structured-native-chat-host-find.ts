import { useCallback, useMemo } from 'react'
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
import { useAppStore } from '@/store/index'
import {
  AGENT_SESSION_FIND_MAIL_JSON_RUNTIME_CAPABILITY,
  AGENT_SESSION_FIND_SEARCH_VARIANTS_RUNTIME_CAPABILITY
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
  const foldSearchVariants =
    useStructuredAgentSessionHostCapabilityState(
      isFindOpen ? target : null,
      AGENT_SESSION_FIND_SEARCH_VARIANTS_RUNTIME_CAPABILITY,
      true
    ) === 'supported'
  const wantsJson = useAppStore((state) => state.settings?.nativeChatShowMailJson === true)
  const supportsJson = useStructuredAgentSessionHostCapabilityState(
    isFindOpen && wantsJson ? target : null,
    AGENT_SESSION_FIND_MAIL_JSON_RUNTIME_CAPABILITY,
    true
  )
  const showMailJson = wantsJson && supportsJson === 'supported'
  const search = useCallback(
    (input: NativeChatFindInput, signal: AbortSignal) => {
      const params = {
        sessionId,
        ...input,
        ...(foldSearchVariants && { foldSearchVariants }),
        ...(showMailJson && { showMailJson })
      }
      return target.kind === 'local'
        ? findLocally(params, signal)
        : waitForPromiseWithSignal(
            callStructuredAgentSession<NativeChatFindResult>(target, 'agentSession.find', params, {
              signal
            }),
            signal
          )
    },
    [foldSearchVariants, showMailJson, sessionId, target]
  )
  const { journalItems: items, liveJournalItems: liveItems } = chat
  const { open: openAt, returnToLive } = chat.historyWindow
  return useMemo(
    () => ({ search, foldSearchVariants, items, liveItems, openAt, returnToLive }),
    [foldSearchVariants, items, liveItems, openAt, returnToLive, search]
  )
}
