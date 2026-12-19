import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionWorkScope } from '../../../shared/agent-session/view/structured-agent-session-main-agent-working'
import { isStructuredAgentSessionMainAgentWorking } from '../../../shared/agent-session/view/structured-agent-session-main-agent-working'
import { activeStructuredAgentSessionTurnId } from '../../../shared/agent-session/view/structured-agent-session-live-turn'
import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import {
  isStructuredAgentSessionToolAction,
  structuredAgentSessionToolCallBlock
} from '../../../shared/agent-session/view/messages/structured-agent-session-tool-call-block'
import { nativeChatStatusRequestOutcome } from '../../../shared/native-chat/transcript/continuation/native-chat-orca-stop-cut'
import { structuredAgentSessionStatusStartedAt } from '../../../shared/agent-session/view/structured-agent-session-status-started-at'
import {
  AGENT_STATUS_TOOL_INPUT_MAX_LENGTH,
  normalizeOptionalField
} from '../../../shared/agent-status/contracts/agent-status-field-normalization'
import { AGENT_STATUS_TOOL_NAME_MAX_LENGTH } from '../../../shared/agent-status/contracts/agent-status-types'
import { describeToolInput } from '../../../shared/native-chat/tools/native-chat-tool-summary'
import type { JournalSqlStatusContext } from './journal-sql-status-context'
import { readJournalSqlOrcaStopCut } from './journal-sql-status-cuts'
import {
  readJournalSqlRequestStatus,
  readJournalSqlTurnFailure
} from './journal-sql-status-requests'
import { readJournalSqlOpenAsyncQuestion } from './journal-sql-status-async-questions'
import { notificationQuestion } from '../../../shared/notifications/agent-notification-preview'
import { structuredAgentSessionAwaitedPrompt } from '../../../shared/agent-session/view/structured-agent-session-awaited-prompt'

export type { JournalStatusState } from './journal-status-state'
import type { JournalStatusState } from './journal-status-state'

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
  const active = activeStructuredAgentSessionTurnId(
    currentBoundary ? [currentBoundary.item] : [],
    scope && ((item) => scope.isCurrentItem(item.itemId))
  )
  const submissions = state
    .statusInputs()
    .filter((send) => !floor || (send.acceptedSequence ?? 0) > floor)
  const owesWork = isStructuredAgentSessionMainAgentWorking(
    active,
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
  const turnFailure =
    turnOutcome === 'failure' ? readJournalSqlTurnFailure(state, floor, request) : undefined
  const openAsyncQuestion = readJournalSqlOpenAsyncQuestion(state, floor)
  const awaited = status === 'attention' ? structuredAgentSessionAwaitedPrompt(actionable) : {}
  const first = actionable[0]?.body
  const desktopQuestion =
    status === 'attention' &&
    first?.kind === 'question' &&
    actionable[0]?.turnScope?.kind === 'turn' &&
    actionable[0].turnScope.turnItemId === currentBoundary?.item.itemId
      ? notificationQuestion(first.question)
      : status === 'idle'
        ? requests.desktopQuestion
        : undefined
  return {
    ...(desktopQuestion !== undefined ? { desktopQuestion } : {}),
    latestRequest: requests.latestRequest,
    ...(turnFailure ? { turnFailure } : {}),
    ...(requests.quietAnswer ? { quietAnswer: true as const } : {}),
    owesWork: status !== 'idle' && owesWork,
    pendingPromptIds: status === 'attention' ? actionable.map((item) => item.itemId) : [],
    summary: {
      status,
      latestPrompt: requests.latestPrompt,
      ...(toolName ? { toolName } : {}),
      ...(toolInput ? { toolInput } : {}),
      ...(requests.lastAssistantMessage
        ? { lastAssistantMessage: requests.lastAssistantMessage }
        : {}),
      ...(turnOutcome ? { turnOutcome } : {}),
      ...(statusStartedAt !== undefined ? { statusStartedAt } : {}),
      ...(openAsyncQuestion ? { openAsyncQuestion } : {}),
      ...awaited
    }
  }
}
