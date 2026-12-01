// What a waiting chat's session asks now, read for its Needs you row without opening the chat: the write
// fence from one history read and the prompt from the host's current requests. No hold, no transcript,
// no timer; the row reads again only when the chat's status in the status feed changes.
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { AgentSessionHistoryResult } from '../../../../src/shared/agent-session/agent-session-wire'
import type { AgentJournalRenderItem } from '../../../../src/shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY } from '../../../../src/shared/agent-session/requests/agent-session-current-requests-capability'
import { createAgentSessionCurrentRequestsReader } from '../../../../src/shared/agent-session/requests/agent-session-current-requests-reader'
import type { AgentSessionCurrentRequestsPiece } from '../../../../src/shared/agent-session/requests/agent-session-current-requests-wire'
import { createNonSecureContextUuid } from '../../../../src/shared/identifiers/non-secure-context-uuid'
import { useOptionalHostProtocolGates } from '../../components/host-connection/host-protocol-gates-context'
import { structuredAgentSessionHostSupport } from '../../session/native-chat/agent-session/mobile-structured-agent-session-host-support'
import {
  callAgentSession,
  STRUCTURED_SEND_TIMEOUT_MS
} from '../../session/native-chat/agent-session/mobile-structured-agent-session-rpc'
import { mobileStructuredSessionStatusFeed } from '../../session/native-chat/agent-session/mobile-structured-session-status-feed'
import { actionableStructuredPrompts } from '../../session/native-chat/input/prompts/mobile-structured-actionable-prompt'
import type {
  StructuredApprovalItem,
  StructuredQuestionItem
} from '../../session/native-chat/input/prompts/mobile-structured-agent-prompts'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'

export type WaitingChatRequest = {
  fence: number
  /** The first prompt it waits on; null when it waits on none. */
  prompt: StructuredApprovalItem | StructuredQuestionItem | null
}

/** One read of the session's fence and prompt; `cancel` stops it, and it fails after the send timeout. */
export function readWaitingChatRequest(
  client: RpcClient,
  sessionId: string
): { result: Promise<WaitingChatRequest>; cancel: () => void } {
  let reader: ReturnType<typeof createAgentSessionCurrentRequestsReader> | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let cancelled = false
  const cancel = (): void => {
    cancelled = true
    clearTimeout(timer)
    reader?.invalidate()
  }
  const result = (async () => {
    const history = await callAgentSession<AgentSessionHistoryResult>(
      client,
      'agentSession.history',
      { sessionId, direction: 'tail', limit: 1 }
    )
    const fence = history.page.fence ?? (history.ok ? undefined : history.fence)
    if (fence === undefined || cancelled) {
      throw new Error('agent_session_fence_unknown')
    }
    const items = await new Promise<AgentJournalRenderItem[]>((resolve, reject) => {
      timer = setTimeout(() => {
        cancel()
        reject(new Error('agent_session_requests_timeout'))
      }, STRUCTURED_SEND_TIMEOUT_MS)
      reader = createAgentSessionCurrentRequestsReader({
        read: (request) =>
          callAgentSession<AgentSessionCurrentRequestsPiece>(
            client,
            'agentSession.currentRequests',
            request
          ),
        complete: (_marker, read) => {
          cancel()
          resolve(read)
        },
        replaceMarker: () => {},
        error: (error) => {
          cancel()
          reject(error)
        }
      })
      // An unknown version: the host answers with its current marker, then the pieces.
      reader.observe({
        contract: AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY,
        sessionId,
        epoch: '',
        publisher: '',
        revision: 0,
        owner: '',
        version: createNonSecureContextUuid()
      })
    })
    const [prompt = null] = actionableStructuredPrompts({ items: [], currentRequests: items })
    return { fence, prompt } as WaitingChatRequest
  })()
  result.catch(() => {}).finally(cancel)
  return { result, cancel }
}

const noSubscription = (): (() => void) => () => {}

/** The chat's prompt as last read; null until read, or when the read failed. Reads again when the
 *  status feed's line for the session changes. */
export function useWaitingChatRequest(
  client: RpcClient | null,
  sessionId: string
): WaitingChatRequest | null {
  const capabilities = useOptionalHostProtocolGates()?.hostCapabilities
  const statusFeed = useMemo(
    () => structuredAgentSessionHostSupport(capabilities ?? []).statusFeed,
    [capabilities]
  )
  const feed = client && statusFeed ? mobileStructuredSessionStatusFeed(client) : null
  const subscribe = useCallback(
    (listener: () => void) => (feed ? feed.subscribe(listener) : noSubscription()),
    [feed]
  )
  // The session's own summary, which a feed update replaces only when this session changed.
  const readStatus = useCallback(() => feed?.getSnapshot().get(sessionId), [feed, sessionId])
  const status = useSyncExternalStore(subscribe, readStatus, readStatus)
  const [read, setRead] = useState<{
    sessionId: string
    request: WaitingChatRequest | null
  } | null>(null)
  useEffect(() => {
    if (!client) {
      return
    }
    const { result, cancel } = readWaitingChatRequest(client, sessionId)
    let current = true
    void result.then(
      (request) => current && setRead({ sessionId, request }),
      () => current && setRead({ sessionId, request: null })
    )
    return () => {
      current = false
      cancel()
    }
    // Read again when what it waits on changes.
  }, [
    client,
    sessionId,
    status?.status,
    status?.statusStartedAt,
    status?.awaitsApproval?.tool,
    status?.awaitsApproval?.input,
    status?.awaitsBlockingQuestion?.text,
    status?.awaitsQuestion?.itemId
  ])
  // A row keeps its last read while the next lands, so its answers don't blink.
  return read?.sessionId === sessionId ? read.request : null
}
