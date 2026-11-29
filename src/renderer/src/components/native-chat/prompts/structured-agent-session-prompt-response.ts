import {
  supportsStructuredAgentSessionQuestionAnswers,
  supportsStructuredAgentSessionPromptCancel
} from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-support'
import {
  legacyAgentSessionSelectedOptionId,
  type AgentSessionPromptResponse
} from '../../../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import type { AgentSessionPromptResult } from '../../../../../shared/agent-session/agent-session-wire'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  pendingStructuredSessionPrompts,
  type StructuredPromptItem
} from '../../../../../shared/agent-session/view/structured-agent-session-message-projection'
import type { StructuredAgentSessionAction } from '../session/structured/writes/use-structured-agent-session-mutate'
import {
  awaitingCurrentRequestsAuthority,
  type AgentSessionCurrentRequestsState
} from '../../../../../shared/agent-session/requests/agent-session-current-requests'

export async function respondToStructuredAgentSessionPrompt({
  item,
  response,
  action
}: {
  item: StructuredPromptItem
  response: AgentSessionPromptResponse
  action: StructuredAgentSessionAction | null
}): Promise<AgentSessionPromptResult | null> {
  if (!action) {
    return null
  }
  const { body } = item
  const answers = response.kind === 'answers' ? response.answers : []
  const promptTarget = { itemId: item.itemId, expectedRevision: item.revision }
  let fields: Record<string, unknown>
  if (response.kind === 'option') {
    fields = { ...promptTarget, optionId: response.optionId }
  } else if (await supportsStructuredAgentSessionQuestionAnswers(action.target)) {
    // Negotiated before mutate fingerprints the call: older hosts reject the strict field.
    fields = { ...promptTarget, answers }
  } else {
    const optionId =
      body.kind === 'question' ? legacyAgentSessionSelectedOptionId(body, answers) : null
    if (optionId === null) {
      return null
    }
    fields = { ...promptTarget, optionId }
  }
  return action.mutate<AgentSessionPromptResult>(
    body.kind === 'approval' ? 'agentSession.respondToApproval' : 'agentSession.respondToQuestion',
    `agentSession.respondTo:${body.kind}`,
    fields
  )
}

export async function cancelStructuredAgentSessionPrompt(
  action: StructuredAgentSessionAction | null,
  turnId: string | undefined,
  prompt?: { itemId: string; expectedRevision: number },
  /** The reader's current state. While its marker awaits the host's answer, a card is cancelled
   *  by name at the revision pressed, and only while still shown, or not at all. */
  readState?: () => CancelReadState
) {
  if (!action) {
    return null
  }
  const promptTarget = prompt && { ...prompt }
  const atPress = readState?.()
  const awaitingAtPress = atPress !== undefined && awaitingCurrentRequestsAuthority(atPress)
  // While awaiting, the card is the pressed one only on the same journal, session and marker.
  const unchanged = (now: CancelReadState): boolean =>
    atPress !== undefined &&
    now.presented !== false &&
    cancelIdentity(now) === cancelIdentity(atPress)
  let promptSupported = false
  if (promptTarget) {
    try {
      promptSupported = await supportsStructuredAgentSessionPromptCancel(action.target)
    } catch (error) {
      // An unknown capability never stops the turn for an unconfirmed card; elsewhere, as before.
      if (awaitingAtPress || (readState && awaitingCurrentRequestsAuthority(readState()))) {
        return null
      }
      throw error
    }
  }
  if (promptTarget && readState) {
    // The probe awaited: read again, so an answer, a new marker or another chat counts.
    const now = readState()
    if (
      (awaitingAtPress || awaitingCurrentRequestsAuthority(now)) &&
      (!promptSupported || !unchanged(now) || !stillPending(now, promptTarget))
    ) {
      return null
    }
  }
  // Naming neither the card nor a turn would stop the whole chat.
  if (promptTarget && !promptSupported && !turnId) {
    return null
  }
  return action.mutate('agentSession.cancel', 'agentSession.cancel', {
    ...(turnId ? { turnId } : {}),
    ...(promptSupported ? { prompt: promptTarget } : {})
  })
}

type CancelReadState = AgentSessionCurrentRequestsState & {
  epoch: string | null
  fence?: number | null
  /** The host the chat shown now reads from. */
  host?: string
  /** Whether the pane visit the press came from is still the one shown. */
  presented?: boolean
  items: readonly AgentJournalRenderItem[]
  actionablePromptIds?: readonly string[]
}

/** Which host, journal, fence, session and marker a card belongs to; the session is the marker's. */
function cancelIdentity(state: CancelReadState): string {
  const { requestMarker: marker, requestAuthority: authority } = state
  return JSON.stringify([
    state.host,
    state.epoch,
    state.fence,
    marker?.sessionId,
    marker?.epoch,
    marker?.publisher,
    marker?.owner,
    marker?.version,
    authority?.version
  ])
}

function stillPending(
  state: CancelReadState,
  target: { itemId: string; expectedRevision: number }
): boolean {
  const { items, currentRequests, actionablePromptIds } = state
  return pendingStructuredSessionPrompts({
    journalItems: items,
    currentRequests,
    actionablePromptIds
  }).some((item) => item.itemId === target.itemId && item.revision === target.expectedRevision)
}
