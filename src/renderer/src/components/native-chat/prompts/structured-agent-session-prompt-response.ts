import {
  supportsStructuredAgentSessionQuestionAnswers,
  supportsStructuredAgentSessionPromptCancel
} from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-support'
import { structuredAgentSessionHostKey } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import {
  legacyAgentSessionSelectedOptionId,
  type AgentSessionPromptResponse
} from '../../../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import type { AgentSessionPromptResult } from '../../../../../shared/agent-session/agent-session-wire'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  awaitingCurrentRequestsAuthority,
  type AgentSessionCurrentRequestsState
} from '../../../../../shared/agent-session/requests/agent-session-current-requests'
import { EMPTY_STRUCTURED_AGENT_SESSION } from '../../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import {
  pendingStructuredSessionPrompts,
  type StructuredPromptItem
} from '../../../../../shared/agent-session/view/structured-agent-session-message-projection'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { findStructuredAgentSessionReadOwner } from '../session/structured/read/structured-agent-session-read-owner-registry'
import type {
  AdmitStructuredAgentSessionAction,
  CaptureStructuredAgentSessionPresentation,
  StructuredAgentSessionAction
} from '../session/structured/writes/use-structured-agent-session-mutate'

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
    fields = {
      ...promptTarget,
      optionId: response.optionId,
      ...(response.feedback !== undefined ? { feedback: response.feedback } : {})
    }
  } else if (
    // Files were offered only by a host that takes them, so a failed probe must not drop them.
    answers.some((answer) => answer.attachments?.length) ||
    (await supportsStructuredAgentSessionQuestionAnswers(action.target))
  ) {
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

export type CancelPromptReadState = AgentSessionCurrentRequestsState & {
  epoch: string | null
  fence?: number | null
  host?: string
  presented?: boolean
  items: readonly AgentJournalRenderItem[]
  actionablePromptIds?: readonly string[]
}

function cancelIdentity(state: CancelPromptReadState): string {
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
  state: CancelPromptReadState,
  target: { itemId: string; expectedRevision: number }
): boolean {
  const { items, currentRequests, actionablePromptIds } = state
  return pendingStructuredSessionPrompts({
    journalItems: items,
    currentRequests,
    actionablePromptIds
  }).some((item) => item.itemId === target.itemId && item.revision === target.expectedRevision)
}

export async function cancelStructuredAgentSessionPrompt(
  action: StructuredAgentSessionAction | null,
  turnId: string | undefined,
  prompt?: { itemId: string; expectedRevision: number },
  readState?: () => CancelPromptReadState
) {
  if (!action) {
    return null
  }
  const promptTarget = prompt && { ...prompt }
  const atPress = readState?.()
  const awaitingAtPress = atPress !== undefined && awaitingCurrentRequestsAuthority(atPress)
  const unchanged = (now: CancelPromptReadState): boolean =>
    atPress !== undefined &&
    now.presented !== false &&
    cancelIdentity(now) === cancelIdentity(atPress)
  let promptSupported = false
  if (promptTarget) {
    try {
      promptSupported = await supportsStructuredAgentSessionPromptCancel(action.target)
    } catch (error) {
      if (awaitingAtPress || (readState && awaitingCurrentRequestsAuthority(readState()))) {
        return null
      }
      throw error
    }
  }
  if (promptTarget && readState) {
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

/** Cancel bound to the pressed chat's live read owner and pane visit so an async capability probe cannot retarget. */
export function structuredPromptCancel(args: {
  admit: AdmitStructuredAgentSessionAction
  sessionId: string
  target: RuntimeClientTarget
  capturePresentation: CaptureStructuredAgentSessionPresentation
}) {
  const { admit, capturePresentation, sessionId, target } = args
  return (turnId: string | undefined, prompt?: { itemId: string; expectedRevision: number }) => {
    const presented = capturePresentation()
    const host = structuredAgentSessionHostKey(target)
    return cancelStructuredAgentSessionPrompt(admit(), turnId, prompt, () => {
      const reader = findStructuredAgentSessionReadOwner(sessionId, target)
      return reader
        ? { ...reader.getSnapshot().state, host, presented: presented() }
        : { ...EMPTY_STRUCTURED_AGENT_SESSION, host, presented: false }
    })
  }
}
