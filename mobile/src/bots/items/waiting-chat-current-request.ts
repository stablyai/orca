// What a waiting chat asks now, read for its Needs you row without opening the chat: the write fence
// from one history read and the prompt from the host's current requests.
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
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
import { useRouteRelaysCapability } from '../../worktree/execution-hosts/workspace-server-context'
import { subscribeToNothing } from '../../../../src/shared/collections/subscribe-to-nothing'

export type WaitingChatRequest = {
  fence: number
  prompt: StructuredApprovalItem | StructuredQuestionItem | null
}

/** `cancel` stops it; it fails after the send timeout. */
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
    const prompt =
      actionableStructuredPrompts({ items: [], currentRequests: items }).find(
        (item): item is StructuredApprovalItem | StructuredQuestionItem =>
          item.body.kind === 'approval' || item.body.kind === 'question'
      ) ?? null
    const request: WaitingChatRequest = { fence, prompt }
    return request
  })()
  result.catch(() => {}).finally(cancel)
  return { result, cancel }
}

/** The chat's prompt for its current status; null while loading a replacement, on failure, or when
 *  the host does not support currentRequests. */
export function useWaitingChatRequest(
  client: RpcClient | null,
  sessionId: string
): WaitingChatRequest | null {
  const gates = useOptionalHostProtocolGates()
  const relayed = useRouteRelaysCapability(AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY)
  const statusFeed = structuredAgentSessionHostSupport(gates?.hostCapabilities ?? []).statusFeed
  const currentRequestsSupported =
    gates === null
      ? true
      : gates.hostCapabilities.includes(AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY) && relayed
  const feed = client && statusFeed ? mobileStructuredSessionStatusFeed(client) : null
  const subscribe = useCallback(
    (listener: () => void) => (feed ? feed.subscribe(listener) : subscribeToNothing()),
    [feed]
  )
  const readStatus = useCallback(() => feed?.getSnapshot().get(sessionId), [feed, sessionId])
  const status = useSyncExternalStore(subscribe, readStatus, readStatus)
  const statusKey = status
    ? JSON.stringify([
        status.status,
        status.statusStartedAt ?? null,
        status.awaitsApproval?.tool ?? null,
        status.awaitsApproval?.input ?? null,
        status.awaitsBlockingQuestion?.text ?? null,
        status.awaitsQuestion?.itemId ?? null
      ])
    : ''
  const [read, setRead] = useState<{
    client: RpcClient
    sessionId: string
    statusKey: string
    request: WaitingChatRequest | null
  } | null>(null)
  const matchesCurrent =
    client !== null &&
    currentRequestsSupported &&
    read !== null &&
    read.client === client &&
    read.sessionId === sessionId &&
    read.statusKey === statusKey
  // Drop stale reads immediately so a capability outage or status flap cannot resurrect a prior prompt.
  if (read !== null && !matchesCurrent) {
    setRead(null)
  }
  useEffect(() => {
    if (!client || !currentRequestsSupported) {
      return
    }
    const { result, cancel } = readWaitingChatRequest(client, sessionId)
    let current = true
    void result.then(
      (request) => current && setRead({ client, sessionId, statusKey, request }),
      () => current && setRead({ client, sessionId, statusKey, request: null })
    )
    return () => {
      current = false
      cancel()
    }
  }, [client, sessionId, statusKey, currentRequestsSupported])
  // Never keep a prior prompt visible once status, session or client moved on.
  return matchesCurrent ? read.request : null
}
