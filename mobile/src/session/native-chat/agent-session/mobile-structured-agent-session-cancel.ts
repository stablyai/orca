import { useCallback, useLayoutEffect, useRef } from 'react'
import { useHostUpdateToast } from '../../../host-update-notice/HostUpdateNotice'
import type { StructuredAgentSessionHostSupport } from './mobile-structured-agent-session-host-support'
import type { AgentSessionCancelResult } from '../../../../../src/shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionState } from '../../../../../src/shared/agent-session/view/live-read/structured-agent-session-reducer'
import { runningStructuredAgentSessionTurnId } from '../../../../../src/shared/agent-session/view/structured-agent-session-live-turn'
import {
  joinStructuredAgentSessionStop,
  structuredAgentSessionStopIsJoinable
} from '../../../../../src/shared/agent-session/requests/structured-agent-session-stop-join'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import {
  requestStructuredAgentSessionMutation,
  type StructuredAgentSessionMutationCallResult
} from './mobile-structured-agent-session-rpc'
import { actionableStructuredPrompts } from '../input/prompts/mobile-structured-actionable-prompt'
import { structuredStateOwner } from '../transcript/persistence/mobile-native-chat-transcript-writer'
import { awaitingCurrentRequestsAuthority } from '../../../../../src/shared/agent-session/requests/agent-session-current-requests'

type PromptIdentity = { itemId: string; expectedRevision: number }

export function pendingStructuredPromptIdentity(
  state: Pick<StructuredAgentSessionState, 'items' | 'currentRequests' | 'actionablePromptIds'>
): PromptIdentity | undefined {
  const [prompt] = actionableStructuredPrompts(state)
  return prompt ? { itemId: prompt.itemId, expectedRevision: prompt.revision } : undefined
}

/** The state was reduced for this chat over this very client connection, not one with the same key. */
function reducedFor(
  state: StructuredAgentSessionState,
  key: string | null,
  client: RpcClient | null
): boolean {
  const owner = structuredStateOwner(state)
  return owner !== undefined && owner.key === key && owner.client === client
}

export async function requestMobileStructuredAgentSessionCancel(args: {
  client: RpcClient | null
  sessionId: string | null
  enabled: boolean
  stateRef: { readonly current: StructuredAgentSessionState }
  /** The pressed card's chat (host, agent and session); the state read must be that chat's, reduced
   *  over the client this Cancel sends through. */
  sessionKey: string | null
  promptCancelSupported: boolean | null
  prompt?: PromptIdentity
  /** Whether the host answers a repeated Stop of a turn quietly; null until the status probe answers. */
  hostAnswersRepeatedStops: boolean | null
  /** Whether the host takes a Stop naming no turn; null until the status probe answers. */
  hostStopsConversation: boolean | null
  // Join in-flight repeats only on legacy hosts that cannot quietly answer repeated Stop.
  inFlight: Map<string, Promise<boolean>>
  onSendError: (message: string) => void
  /** The chat's computer's shared update line, for a refusal only an update fixes. */
  hostUpdate?: string
}): Promise<boolean> {
  const { client, enabled, inFlight, onSendError, sessionId, stateRef, hostUpdate } = args
  const current = stateRef.current
  const turnId = runningStructuredAgentSessionTurnId(current)
  // Check the capability before fields enter the fingerprint.
  const prompt = args.prompt && args.promptCancelSupported === true ? args.prompt : undefined
  // While the host has not answered its marker, a card is cancelled by name at the revision
  // pressed, and only while still shown, never by stopping its turn.
  if (
    args.prompt &&
    awaitingCurrentRequestsAuthority(current) &&
    (!prompt ||
      // stateRef follows the shown chat a layout effect late: it must be this chat's state.
      current.requestMarker?.sessionId !== sessionId ||
      !reducedFor(current, args.sessionKey, client) ||
      !actionableStructuredPrompts(current).some(
        (item) => item.itemId === prompt.itemId && item.revision === prompt.expectedRevision
      ))
  ) {
    onSendError('Stop not sent')
    return false
  }
  // Conversation Stop also covers un-echoed sends; card Cancel must still name its originating turn.
  const unnamed = args.hostStopsConversation === true && !args.prompt
  // A card with no running turn names only itself; the host routes it.
  if (
    !client ||
    !sessionId ||
    !enabled ||
    current.fence === null ||
    (!turnId && !unnamed && !prompt)
  ) {
    onSendError('Stop not sent')
    return false
  }
  const fields = unnamed ? {} : { ...(turnId ? { turnId } : {}), ...(prompt ? { prompt } : {}) }
  // Mint an id for each Stop so the ledger cannot replay an earlier press instead of stopping work.
  const fence = current.fence
  const stop = () => sendStop({ client, sessionId, fence, fields, onSendError, hostUpdate })
  if (
    args.hostAnswersRepeatedStops === true ||
    !structuredAgentSessionStopIsJoinable('agentSession.cancel', fields)
  ) {
    return stop()
  }
  // Legacy hosts need client-side joining until they support quiet repeated Stop.
  return joinStructuredAgentSessionStop(
    inFlight,
    `${sessionId}:agentSession.cancel:${JSON.stringify(fields)}`,
    stop
  )
}

async function sendStop(input: {
  client: RpcClient
  sessionId: string
  fence: number
  fields: Record<string, unknown>
  onSendError: (message: string) => void
  hostUpdate: string | undefined
}): Promise<boolean> {
  const result: StructuredAgentSessionMutationCallResult<AgentSessionCancelResult> =
    await requestStructuredAgentSessionMutation<AgentSessionCancelResult>({
      client: input.client,
      method: 'agentSession.cancel',
      fingerprintMethod: 'agentSession.cancel',
      sessionId: input.sessionId,
      expectedRuntimeFence: input.fence,
      fields: input.fields,
      ...(input.hostUpdate ? { hostUpdate: input.hostUpdate } : {})
    })
  if (result.status === 'accepted') {
    return true
  }
  if (result.status === 'unknown') {
    input.onSendError('Stop unconfirmed — check chat before retrying')
  } else if (result.status === 'refused') {
    input.onSendError(result.message)
  } else if (result.status === 'failed') {
    input.onSendError(result.message)
  }
  return false
}

/** The chat's Stop and prompt cancel, with the host's Stop facts read from its capabilities. */
export function useMobileStructuredRequestCancel(args: {
  client: RpcClient | null
  sessionId: string | null
  enabled: boolean
  hostSupport: StructuredAgentSessionHostSupport | null
  sessionKey: string | null
  stateRef: { readonly current: StructuredAgentSessionState }
  onSendError: (message: string) => void
}): (prompt?: PromptIdentity) => Promise<boolean> {
  const { client, enabled, hostSupport, onSendError, sessionId, sessionKey, stateRef } = args
  const promptCancelSupported = hostSupport?.promptCancel ?? null
  const hostAnswersRepeatedStops = hostSupport?.quietRepeatedStop ?? null
  const hostStopsConversation = hostSupport?.conversationStop ?? null
  // Legacy hosts must join repeated Stop while the first turn cancel remains pending.
  const inFlightStopsRef = useRef(new Map<string, Promise<boolean>>())
  const hostUpdate = useHostUpdateToast().message
  const scope = useRef<{ client: RpcClient; sessionKey: string } | null>(null)
  useLayoutEffect(() => {
    scope.current = enabled && client && sessionKey ? { client, sessionKey } : null
    return () => {
      scope.current = null
    }
  }, [client, enabled, sessionKey])
  return useCallback(
    (prompt?: PromptIdentity): Promise<boolean> => {
      const active = scope.current
      if (prompt && (!active || active.client !== client || active.sessionKey !== sessionKey)) {
        onSendError('Stop not sent')
        return Promise.resolve(false)
      }
      return requestMobileStructuredAgentSessionCancel({
        client,
        enabled,
        hostAnswersRepeatedStops,
        hostStopsConversation,
        inFlight: inFlightStopsRef.current,
        onSendError,
        hostUpdate,
        prompt,
        promptCancelSupported,
        sessionId,
        sessionKey,
        stateRef
      })
    },
    [
      client,
      enabled,
      hostAnswersRepeatedStops,
      hostStopsConversation,
      hostUpdate,
      onSendError,
      promptCancelSupported,
      sessionId,
      sessionKey,
      stateRef
    ]
  )
}
