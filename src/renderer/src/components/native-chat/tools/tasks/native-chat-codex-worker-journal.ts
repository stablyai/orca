import { useMemo } from 'react'
import type { StructuredAgentSubagentRoster } from '../../../../../../shared/agent-session/view/structured-agent-session-subagent-roster'
import {
  describeActiveToolCall,
  selectActiveToolCall
} from '../../../../../../shared/native-chat/tools/native-chat-tool-activity'
import { useCodexWorkerPreviewHistory } from './use-codex-worker-preview-history'
import { scopeCodexWorkerRoster } from './native-chat-codex-worker-roster'
import { agentMessageTranscriptText } from '../../../../../../shared/agent-session/view/messages/agent-message-display-text'
import { readAgentJournalTurn } from '../../../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { compareAgentJournalItems } from '../../../../../../shared/agent-session/journal/agent-session-journal-position'
import {
  agentJournalSubmissionKey,
  parseAgentJournalItemKey
} from '../../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { projectStructuredItemToNativeChat } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import {
  isSubagentGroupBlock,
  type NativeChatMessage,
  type NativeChatSubagentEntry,
  type NativeChatSubagentOperation
} from '../../../../../../shared/native-chat/native-chat-types'
import { nativeChatProseToMarkdown } from '../../../../../../shared/native-chat/transcript/row-content/native-chat-prose'
import type { NativeChatPreviewWorker } from '../../subagents/native-chat-open-subagent'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useStructuredAgentSessionRead } from '../../session/structured/read/use-structured-agent-session-read'

export function codexWorkerSubagentEntry(
  worker: NativeChatPreviewWorker,
  options?: AgentJournalSubmission['options'],
  tokens?: number
): NativeChatSubagentEntry {
  return {
    id: worker.dispatchId,
    label: worker.title,
    agentType: 'general-purpose',
    model: options?.model,
    effort: options?.effort,
    tokens,
    state: worker.state,
    startedAt: worker.startedAt,
    settledAt: worker.settledAt ?? undefined,
    lastMessage:
      worker.state === 'working'
        ? (worker.progressNote ?? undefined)
        : (worker.summary ?? undefined)
  }
}

export function useCodexWorkerJournalTarget(
  worker: NativeChatPreviewWorker,
  coordinator: RuntimeClientTarget | null
): RuntimeClientTarget | null {
  const { host, hostEnvironmentId } = worker
  return useMemo(() => {
    if (host === 'local') {
      return coordinator
    }
    // A paired coordinator's pairing IDs aren't the desktop's.
    return coordinator?.kind === 'local' && hostEnvironmentId
      ? { kind: 'environment', environmentId: hostEnvironmentId }
      : null
  }, [coordinator, host, hostEnvironmentId])
}

function codexWorkerDispatchTurn(items: readonly AgentJournalRenderItem[], dispatchId: string) {
  const task = items.find(
    (item) =>
      item.body.kind === 'message' &&
      item.body.role === 'user' &&
      item.body.from?.orchestration?.message === 'task' &&
      item.body.from.orchestration.dispatchId === dispatchId
  )
  const turn =
    task && items.findLast((item) => readAgentJournalTurn(item.body)?.userItemId === task.itemId)
  const lifecycle = readAgentJournalTurn(turn?.body)
  return { task, turn, lifecycle }
}

export function codexWorkerDispatchJournal(
  items: readonly AgentJournalRenderItem[],
  dispatchId: string,
  submissions: readonly AgentJournalSubmission[] = [],
  retained?: StructuredAgentSubagentRoster
) {
  const { task, turn, lifecycle } = codexWorkerDispatchTurn(items, dispatchId)
  const nextTurn =
    turn &&
    items.find(
      (item) =>
        compareAgentJournalItems(item, turn) > 0 &&
        item.agentId === undefined &&
        readAgentJournalTurn(item.body)?.turnId !== undefined &&
        readAgentJournalTurn(item.body)?.turnId !== lifecycle?.turnId
    )
  const prompt =
    task?.body.kind === 'message'
      ? agentMessageTranscriptText(task.body.blocks, task.body.from, task.shortened)
      : ''
  const scoped = turn
    ? items.filter((item) => {
        if (item.turnScope?.kind === 'turn') {
          return item.turnScope.turnItemId === turn.itemId
        }
        if (
          item.agentId !== undefined ||
          compareAgentJournalItems(item, turn) <= 0 ||
          (nextTurn && compareAgentJournalItems(item, nextTurn) >= 0)
        ) {
          return false
        }
        if (item.body.kind === 'agent-start') {
          return true
        }
        // Older hosts omitted scope. Trust only root rows between these turn records.
        if (item.turnScope !== undefined || item.producerKind === 'background') {
          return false
        }
        const key = parseAgentJournalItemKey(item.itemId)
        return (
          key?.provider !== 'codex' ||
          key.turnId === (lifecycle?.providerTurnId ?? lifecycle?.turnId)
        )
      })
    : []
  const roster = turn ? scopeCodexWorkerRoster(items, turn, scoped, retained) : undefined
  const rows = scoped.flatMap((item) => {
    const message = item.agentId === undefined && projectStructuredItemToNativeChat(item)
    return message ? codexWorkerTranscriptRow(message) : []
  })
  return {
    taskFound: task !== undefined,
    options: task
      ? submissions.find(
          (submission) => agentJournalSubmissionKey(submission.clientMessageId) === task.itemId
        )?.options
      : undefined,
    turnId: lifecycle?.turnId,
    lifecycle,
    turnItemId: turn?.itemId,
    prompt,
    rows,
    turnItems: roster?.items ?? scoped,
    missingRoster: roster?.missingRoster ?? false
  }
}

export function codexWorkerOperation(
  rows: ReturnType<typeof codexWorkerTranscriptRows>
): NativeChatSubagentOperation | undefined {
  for (let i = rows.length - 1; i >= 0; i--) {
    const call = selectActiveToolCall(rows[i].tools, {})
    if (call) {
      const { toolName, preview, isCommand } = describeActiveToolCall(call)
      return { toolName: isCommand ? 'Bash' : toolName, input: preview || undefined }
    }
  }
  return undefined
}

export function codexWorkerTranscriptRows(messages: readonly NativeChatMessage[]) {
  return messages.flatMap(codexWorkerTranscriptRow)
}

function codexWorkerTranscriptRow(message: NativeChatMessage) {
  const text = message.role === 'assistant' ? nativeChatProseToMarkdown(message.blocks) : ''
  const tools = message.blocks.filter(
    (block) => block.type === 'tool-call' || block.type === 'tool-result'
  )
  const groups = message.blocks.filter(isSubagentGroupBlock)
  return text || tools.length || groups.length || message.agentStartDispatchId
    ? [{ id: message.id, text, tools, groups }]
    : []
}

function useCodexWorkerRead(
  sessionId: string,
  target: RuntimeClientTarget,
  isVisible: boolean,
  showsReplyText: boolean
) {
  return useStructuredAgentSessionRead({
    sessionId,
    target,
    isVisible,
    isViewed: false,
    showsReplyText,
    showsPromptSuggestions: false
  })
}

function codexWorkerTurnUsage(
  read: ReturnType<typeof useStructuredAgentSessionRead>,
  turnItemId: string | undefined,
  lifecycle: ReturnType<typeof readAgentJournalTurn>
) {
  const working =
    read.state.working === true &&
    turnItemId !== undefined &&
    turnItemId === read.state.latestTurn?.itemId
  const liveUsage =
    working && read.readCurrent ? read.state.liveContextUsage?.threadTotalTokens : undefined
  return { working, tokens: liveUsage ?? lifecycle?.contextUsage?.threadTotalTokens }
}

export function useCodexWorkerDispatchTokens(
  sessionId: string,
  target: RuntimeClientTarget,
  dispatchId: string,
  isVisible: boolean
): number | undefined {
  const read = useCodexWorkerRead(sessionId, target, isVisible, false)
  const { items } = read.state
  const { task, turn, lifecycle } = useMemo(
    () => codexWorkerDispatchTurn(items, dispatchId),
    [items, dispatchId]
  )
  useCodexWorkerPreviewHistory(read, dispatchId, isVisible, !task)
  return codexWorkerTurnUsage(read, turn?.itemId, lifecycle).tokens
}

export function useCodexWorkerDispatchJournal(
  sessionId: string,
  target: RuntimeClientTarget,
  dispatchId: string,
  isVisible: boolean,
  showsReplyText = true
) {
  const read = useCodexWorkerRead(sessionId, target, isVisible, showsReplyText)
  const journal = useMemo(
    () =>
      codexWorkerDispatchJournal(
        read.state.items,
        dispatchId,
        read.state.submissions,
        read.state.subagentRoster
      ),
    [read.state.items, dispatchId, read.state.submissions, read.state.subagentRoster]
  )
  const history = useCodexWorkerPreviewHistory(
    read,
    dispatchId,
    isVisible,
    !journal.taskFound || journal.missingRoster
  )
  return {
    ...journal,
    ...codexWorkerTurnUsage(read, journal.turnItemId, journal.lifecycle),
    read,
    history
  }
}
