import { nativeChatTaskListTool } from '#shared/native-chat/input/task-lists/native-chat-task-list'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionWorkScope } from '#shared/agent-session/view/structured-agent-session-main-agent-working'
import {
  isStructuredAgentSessionCommandOnlyWork,
  isStructuredAgentSessionMainAgentWorking
} from '#shared/agent-session/view/structured-agent-session-main-agent-working'
import { activeStructuredAgentSessionTurn } from '#shared/agent-session/view/structured-agent-session-live-turn'
import { readAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import {
  isStructuredAgentSessionToolAction,
  structuredAgentSessionToolCallBlock
} from '#shared/agent-session/view/messages/structured-agent-session-tool-call-block'
import { nativeChatStatusRequestOutcome } from '#shared/native-chat/transcript/continuation/native-chat-orca-stop-cut'
import { structuredAgentSessionStatusStartedAt } from '#shared/agent-session/view/structured-agent-session-status-started-at'
import {
  AGENT_STATUS_TOOL_INPUT_MAX_LENGTH,
  normalizeOptionalField
} from '#shared/agent-status/contracts/agent-status-field-normalization'
import { AGENT_STATUS_TOOL_NAME_MAX_LENGTH } from '#shared/agent-status/contracts/agent-status-types'
import { describeToolInput } from '#shared/native-chat/tools/native-chat-tool-summary'
import type { NativeChatToolCallBlock } from '#shared/native-chat/native-chat-types'
import { nativeChatToolCategory } from '#shared/native-chat/tools/native-chat-tool-icon'
import { connectorTurnCommand } from '#shared/connectors/connector-turn-activity-line'
import type { JournalSqlStatusContext } from './journal-sql-status-context'
import { readJournalSqlOrcaStopCut } from '../journal-sql-status-cuts'
import {
  readJournalSqlRequestStatus,
  readJournalSqlTurnFailure
} from './journal-sql-status-requests'
import { readJournalSqlOpenAsyncQuestion } from './journal-sql-status-async-questions'
import { structuredAgentSessionAwaitedPrompt } from '#shared/agent-session/view/structured-agent-session-awaited-prompt'
import { agentSessionCurrentContextBody } from '#shared/agent-session/conversation-context/agent-session-context-clear'
import { readJournalSqlQuietReplyEndedAt } from './journal-sql-quiet-answer'

import type { JournalStatusState } from './journal-status-state'
import {
  journalDomainPreviousRefusal,
  readJournalDomainPersonSentAt
} from './journal-domain-status-inputs'
import { journalPlanWrite } from '../writing/journal-writer-changes'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import {
  orchestrationMailNotice,
  readAgentMessageSource
} from '#shared/agent-session/journal/agent-session-message-source'

/** Compose named facts in one snapshot; scope remains the caller's live execution authority. */
export function readJournalSqlStatusState(
  state: JournalSqlStatusContext,
  currentFence?: number | null,
  scope?: StructuredAgentSessionWorkScope,
  botSession = false
): JournalStatusState {
  const requests = readJournalSqlRequestStatus(state, currentFence, botSession)
  if (!requests.hasRequest) {
    return {
      summary: { status: null, latestPrompt: '' },
      latestRequest: null,
      owesWork: false,
      pendingPromptIds: []
    }
  }
  const selects = state.select
  const floor = selects({ kind: 'clear' })[Symbol.iterator]().next().value?.item.sequence ?? 0
  const pending = [...selects({ kind: 'pending-prompts', floor })].flatMap(({ item }) => {
    const displayed = state.displayed(item.itemId)
    return displayed ? [displayed] : []
  })
  const actionable = pending.filter((item) => !scope || scope.isCurrentItem(item.itemId))
  const boundary = selects({ kind: 'boundary' })[Symbol.iterator]().next().value
  const currentBoundary =
    boundary && (!floor || boundary.item.sequence > floor) ? boundary : undefined
  const activeTurn = activeStructuredAgentSessionTurn(
    currentBoundary ? [currentBoundary.item] : [],
    scope && ((item) => scope.isCurrentItem(item.itemId))
  )
  const submissions = state
    .statusInputs()
    .filter((send) => !floor || (send.acceptedSequence ?? 0) > floor)
  const owesWork = isStructuredAgentSessionMainAgentWorking(
    activeTurn?.turnId ?? null,
    submissions,
    currentFence,
    scope
  )
  const status = actionable.length > 0 ? 'attention' : owesWork ? 'working' : 'idle'
  let tool: AgentJournalRenderItem | null = null
  if (
    status === 'working' &&
    currentBoundary &&
    readAgentJournalTurn(currentBoundary.item.body)?.state === 'running'
  ) {
    const selected =
      selects({ kind: 'tools', after: currentBoundary.position, running: true })
        [Symbol.iterator]()
        .next().value ??
      selects({ kind: 'tools', after: currentBoundary.position })[Symbol.iterator]().next().value
    tool = selected ? state.displayed(selected.item.itemId) : null
  }
  const block =
    tool && isStructuredAgentSessionToolAction(tool.body)
      ? structuredAgentSessionToolCallBlock(tool.body, tool.itemId)
      : null
  const toolName = block
    ? normalizeOptionalField(block.name, AGENT_STATUS_TOOL_NAME_MAX_LENGTH)
    : undefined
  const toolInput = block
    ? normalizeOptionalField(describeToolInput(block.input), AGENT_STATUS_TOOL_INPUT_MAX_LENGTH)
    : undefined
  const toolCommand = block ? connectorTurnCommand(block.name, block.input) : undefined
  const runningToolCategory =
    activeTurn && toolName ? currentToolCategory(tool, block, scope) : undefined
  const request = status === 'idle' ? requests.latestRequest : null
  // Status words only an interrupted request by its cause; a finished one needs no cut read.
  const turnOutcome = nativeChatStatusRequestOutcome(
    request,
    request?.turnState === 'interrupted' && request.outcome === null
      ? readJournalSqlOrcaStopCut(state, floor)
      : null
  )
  const latestTurn =
    status === 'working'
      ? selects({ kind: 'turns', floor })[Symbol.iterator]().next().value?.item
      : undefined
  const timestampItems = status === 'attention' ? pending : latestTurn ? [latestTurn] : []
  const statusStartedAt = structuredAgentSessionStatusStartedAt(
    status,
    timestampItems,
    submissions,
    currentFence,
    request
  )
  const attentionTurnAt =
    turnOutcome === 'success'
      ? readJournalSqlQuietReplyEndedAt(state, floor, requests.quietFallback, statusStartedAt)
      : undefined
  const personSentAt = readJournalDomainPersonSentAt(
    state.scope,
    state.queueRevision,
    state.submissionsRevision
  )
  const turnFailure =
    turnOutcome === 'failure' ? readJournalSqlTurnFailure(state, floor, request) : undefined
  const repeatedRefusal =
    turnFailure &&
    request?.kind === 'refused-send' &&
    repeatedMailRefusal(state, request.id, floor, turnFailure.kind)
  const openAsyncQuestion = readJournalSqlOpenAsyncQuestion(state, floor)
  const awaited = status === 'attention' ? structuredAgentSessionAwaitedPrompt(actionable) : {}
  const commandOnly =
    status === 'working' &&
    isStructuredAgentSessionCommandOnlyWork(
      activeTurn,
      submissions,
      agentSessionCurrentContextBody(state.displayed, floor),
      currentFence,
      scope
    )
  return {
    latestRequest: requests.latestRequest,
    ...(turnFailure ? { turnFailure } : {}),
    ...(repeatedRefusal ? { repeatedMailRefusal: true as const } : {}),
    ...(toolCommand ? { toolCommand } : {}),
    ...(runningToolCategory ? { runningToolCategory } : {}),
    ...(tool && toolName && nativeChatTaskListTool(toolName)
      ? { planWrite: journalPlanWrite(tool, state.epoch) }
      : {}),
    ...(requests.quietAnswer ? { quietAnswer: true as const } : {}),
    ...(requests.withoutAssistantMessage ? { withoutAssistantMessage: true as const } : {}),
    ...(requests.lastAssistantItemId ? { lastAssistantItemId: requests.lastAssistantItemId } : {}),
    owesWork: status !== 'idle' && owesWork,
    pendingPromptIds: status === 'attention' ? actionable.map((item) => item.itemId) : [],
    summary: {
      status,
      ...(commandOnly ? { commandOnly: true as const } : {}),
      latestPrompt: requests.latestPrompt,
      ...(requests.botLatestRequest !== undefined
        ? { botLatestRequest: requests.botLatestRequest }
        : {}),
      ...(toolName ? { toolName } : {}),
      ...(toolInput ? { toolInput } : {}),
      ...(requests.lastAssistantMessage
        ? { lastAssistantMessage: requests.lastAssistantMessage }
        : {}),
      ...(turnOutcome ? { turnOutcome } : {}),
      ...(statusStartedAt !== undefined ? { statusStartedAt } : {}),
      ...(attentionTurnAt !== undefined ? { attentionTurnAt } : {}),
      ...(personSentAt !== undefined ? { personSentAt } : {}),
      ...(openAsyncQuestion ? { openAsyncQuestion } : {}),
      ...awaited
    }
  }
}

function currentToolCategory(
  tool: AgentJournalRenderItem | null,
  block: NativeChatToolCallBlock | null,
  scope?: StructuredAgentSessionWorkScope
): JournalStatusState['runningToolCategory'] {
  if (!tool || block?.state !== 'running' || (scope && !scope.isCurrentItem(tool.itemId))) {
    return undefined
  }
  // Classify the call itself, so a shell keeps its terminal glyph regardless of the command.
  return nativeChatToolCategory(block.name, block.mcpIdentity) ?? 'other'
}

function repeatedMailRefusal(
  state: JournalSqlStatusContext,
  itemId: string,
  floor: number,
  kind: string
): boolean {
  const current = state
    .statusInputs()
    .find(
      (send) =>
        send.dispatchState === 'rejected' &&
        agentJournalSubmissionKey(send.clientMessageId) === itemId
    )
  if (current?.source?.kind !== 'agent' || !current.payloadFingerprint) {
    return false
  }
  const notice = (id: string) => {
    const body = state.displayed(id)?.body
    return body?.kind === 'message'
      ? orchestrationMailNotice(readAgentMessageSource(body.from))
      : null
  }
  const mail = notice(itemId)
  if (!mail) {
    return false
  }
  const previous = journalDomainPreviousRefusal(
    state.scope,
    current.payloadFingerprint,
    state.inputOrdinal(current.clientMessageId)
  )
  if (
    !previous ||
    previous.input.dispatchState !== 'rejected' ||
    previous.input.source?.kind !== 'agent' ||
    previous.input.rejection?.kind !== kind ||
    (previous.input.acceptedSequence ?? 0) <= floor
  ) {
    return false
  }
  // The fingerprint excludes the sender metadata. Two different reports can say the same thing.
  const prior = notice(previous.itemId)
  return (
    !!prior &&
    prior.mailbox === mail.mailbox &&
    prior.messages.length === mail.messages.length &&
    mail.messages.every((message, index) => message.messageId === prior.messages[index]?.messageId)
  )
}
