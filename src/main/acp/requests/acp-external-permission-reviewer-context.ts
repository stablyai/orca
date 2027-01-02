// Tracks trusted direct human prompts and compact, output-free recent tool metadata for external permission review.
import type {
  AgentJournalMessageItem,
  AgentJournalQuestionItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionPromptResponse } from '#shared/agent-session/requests/prompts/agent-session-question-answer'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import type { AgentSessionPrependedContext } from '../../native-chat/agent-session-wire/providers/structured-agent-session-dispatch-input'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import type { SessionUpdate, ToolCallUpdate } from '../generated/acp-protocol.generated'
import {
  extractDirectUserMessageText,
  formatAnsweredQuestionForReview,
  MAX_RECENT_USER_MESSAGES,
  mergeSavedAndLiveUserMessages,
  normalizeReviewUserText,
  sliceTailAtCodeUnitLimit
} from './acp-external-permission-reviewer-journal'

const MAX_TRACKED_ACTIONS = 16
const MAX_SNAPSHOT_ACTIONS = 12
const MAX_ACTION_NAME_CHARS = 80
const MAX_ACTION_TITLE_CHARS = 160
const MAX_TARGET_PATH_CHARS = 260
const MAX_PATHS_PER_ACTION = 4
const MAX_RECENT_WRITTEN_PATHS = 16
const MAX_ASSISTANT_MESSAGE_CHARS = 4_000
const SHORT_CONFIRMATION_MAX_CHARS = 60

const PATH_INPUT_KEYS = [
  'Path',
  'path',
  'filePath',
  'file_path',
  'TargetFile',
  'target_file',
  'Destination',
  'destination',
  'AbsolutePath',
  'absolute_path'
] as const

const WRITE_TOOL_NAMES: ReadonlySet<string> = new Set([
  'write_file',
  'edit_file',
  'create_file',
  'write_to_file',
  'replace_file_content',
  'multi_replace_file_content',
  'write',
  'edit',
  'multiedit',
  'notebookedit',
  'apply_patch',
  'str_replace_editor',
  'str_replace_based_edit_tool'
])

export type ExternalPermissionReviewRecentAction = {
  toolKind: string
  toolName: string | null
  title: string | null
  status: string
  targetPaths?: readonly string[]
}

export type ExternalPermissionReviewContext = {
  initialUserMessage?: string
  recentUserMessages: readonly string[]
  recentActions: readonly ExternalPermissionReviewRecentAction[]
  recentWrittenPaths: readonly string[]
  approvedPlanMessage?: string
  lastAssistantMessage?: string
  scratchFolder?: string
}

type TrackedAction = {
  toolCallId: string
  toolKind: string
  toolName: string | null
  title: string | null
  status: string
  targetPaths: string[]
  isWrite: boolean
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function normalizeSingleLine(raw: string | null | undefined, limit: number): string | null {
  if (typeof raw !== 'string') {
    return null
  }
  const singleLine = raw.replace(/\s+/gu, ' ').trim()
  return singleLine ? sliceAtCodeUnitLimit(singleLine, limit) : null
}

function extractTargetPaths(update: ToolCallUpdate): string[] {
  const paths: string[] = []
  const push = (candidate: unknown): void => {
    const trimmed = typeof candidate === 'string' ? candidate.trim() : ''
    if (!trimmed || paths.length >= MAX_PATHS_PER_ACTION) {
      return
    }
    const bounded = sliceAtCodeUnitLimit(trimmed, MAX_TARGET_PATH_CHARS)
    if (!paths.includes(bounded)) {
      paths.push(bounded)
    }
  }
  update.locations?.forEach((location) => push(location.path))
  const rawInput = update.rawInput
  if (isRecord(rawInput)) {
    PATH_INPUT_KEYS.forEach((key) => push(rawInput[key]))
  }
  return paths
}

function isWriteTool(toolKind: string, toolName: string | null): boolean {
  const normalized = toolName?.trim().toLowerCase() ?? ''
  return (
    toolKind === 'edit' ||
    (normalized.length > 0 &&
      (WRITE_TOOL_NAMES.has(normalized) ||
        WRITE_TOOL_NAMES.has(normalized.split(':').at(-1) ?? normalized)))
  )
}

export class AcpExternalPermissionReviewContextTracker {
  private savedWindow: { first?: string; recent: string[] } | null = null
  private savedLoaded = false
  private readonly liveUserMessages: string[] = []
  private firstLiveUserMessage: string | undefined
  private readonly actions = new Map<string, TrackedAction>()
  private readonly deniedToolCallIds = new Set<string>()
  private readonly writtenPaths: string[] = []
  private savedLastAssistantMessage: string | undefined
  private pinnedPlanAssistantText: string | undefined
  private previousLiveAssistantText = ''
  private liveAssistantText = ''
  private liveAssistantStreaming = false
  private _userMessageEpoch = 0
  private _activityGeneration = 0

  get hasLoadedSavedUserMessages(): boolean {
    return this.savedLoaded
  }

  get userMessageEpoch(): number {
    return this._userMessageEpoch
  }

  get activityGeneration(): number {
    return this._activityGeneration
  }

  markToolCallDenied(toolCallId: string): void {
    if (!toolCallId) {
      return
    }
    this.deniedToolCallIds.delete(toolCallId)
    this.deniedToolCallIds.add(toolCallId)
    while (this.deniedToolCallIds.size > 64) {
      const oldest = this.deniedToolCallIds.values().next().value
      if (oldest === undefined) {
        break
      }
      this.deniedToolCallIds.delete(oldest)
    }
  }

  seedSavedUserMessages(messages: readonly string[]): void {
    if (this.savedLoaded) {
      return
    }
    this.savedLoaded = true
    let first: string | undefined
    const recent: string[] = []
    for (const raw of messages) {
      const text = normalizeReviewUserText(raw)
      if (!text) {
        continue
      }
      first ??= text
      recent.push(text)
      if (recent.length > MAX_RECENT_USER_MESSAGES) {
        recent.shift()
      }
    }
    this.savedWindow = recent.length > 0 ? { ...(first ? { first } : {}), recent } : null
  }

  seedSavedLastAssistantMessage(message: string | null | undefined): void {
    if (this.savedLastAssistantMessage !== undefined || typeof message !== 'string') {
      return
    }
    const trimmed = message.replace(/\r\n/gu, '\n').trim()
    if (trimmed) {
      this.savedLastAssistantMessage = sliceTailAtCodeUnitLimit(
        trimmed,
        MAX_ASSISTANT_MESSAGE_CHARS
      )
    }
  }

  observeAssistantChunk(text: string): void {
    if (!text) {
      return
    }
    this._activityGeneration += 1
    if (!this.liveAssistantStreaming) {
      const previous = this.liveAssistantText.replace(/\r\n/gu, '\n').trim()
      if (previous) {
        this.previousLiveAssistantText = previous
      }
      this.liveAssistantText = ''
      this.liveAssistantStreaming = true
    }
    // Keep the tail of assistant prose, where concrete plans and upcoming commands live.
    this.liveAssistantText = sliceTailAtCodeUnitLimit(
      `${this.liveAssistantText}${text}`,
      MAX_ASSISTANT_MESSAGE_CHARS
    )
  }

  private currentAssistantProposal(): string | undefined {
    const text =
      this.liveAssistantText.replace(/\r\n/gu, '\n').trim() ||
      this.previousLiveAssistantText ||
      this.savedLastAssistantMessage
    return text || undefined
  }

  private pushLiveUserMessage(text: string): void {
    this.firstLiveUserMessage ??= text
    this.liveUserMessages.push(text)
    if (this.liveUserMessages.length > MAX_RECENT_USER_MESSAGES) {
      this.liveUserMessages.shift()
    }
  }

  recordQuestionAnswer(body: AgentJournalQuestionItem, response: AgentSessionPromptResponse): void {
    const text = formatAnsweredQuestionForReview(body, response)
    if (!text) {
      return
    }
    const proposal = this.currentAssistantProposal()
    if (proposal) {
      this.pinnedPlanAssistantText = proposal
    }
    this._userMessageEpoch += 1
    this.liveAssistantStreaming = false
    this.pushLiveUserMessage(text)
  }

  recordManualApproval(toolLabel: string): void {
    const text = normalizeReviewUserText(`[User manually approved] ${toolLabel}`)
    if (!text) {
      return
    }
    this._userMessageEpoch += 1
    this.pushLiveUserMessage(text)
  }

  recordUserMessage(
    body: AgentJournalMessageItem,
    prependedContext?: AgentSessionPrependedContext
  ): void {
    const text = extractDirectUserMessageText(body, prependedContext)
    if (!text) {
      return
    }
    if (text.length >= SHORT_CONFIRMATION_MAX_CHARS) {
      this.pinnedPlanAssistantText = undefined
    } else {
      const proposal = this.currentAssistantProposal()
      if (proposal) {
        this.pinnedPlanAssistantText = proposal
      }
    }
    this._userMessageEpoch += 1
    // Keep the previous assistant message visible to short confirmations until the next assistant reply streams.
    this.liveAssistantStreaming = false
    this.pushLiveUserMessage(text)
  }

  observeToolUpdate(
    update: ToolCallUpdate,
    dialect?: Pick<AcpDialect, 'toolName'>,
    isNewToolCall?: boolean
  ): void {
    const callId = update.toolCallId
    const previous = this.actions.get(callId)
    const toolKind = update.kind ?? previous?.toolKind ?? 'other'
    const toolName =
      normalizeSingleLine(dialect?.toolName?.(update) ?? update.name, MAX_ACTION_NAME_CHARS) ??
      previous?.toolName ??
      null
    const title =
      normalizeSingleLine(update.title, MAX_ACTION_TITLE_CHARS) ?? previous?.title ?? null
    const status = update.status ?? previous?.status ?? 'pending'
    const startedNewCall =
      isNewToolCall ?? (previous === undefined && status !== 'failed' && status !== 'completed')
    if (
      startedNewCall &&
      previous === undefined &&
      status !== 'failed' &&
      !this.deniedToolCallIds.has(callId)
    ) {
      this._activityGeneration += 1
    }
    const targetPaths = [...(previous?.targetPaths ?? [])]
    for (const path of extractTargetPaths(update)) {
      if (targetPaths.length >= MAX_PATHS_PER_ACTION) {
        break
      }
      if (!targetPaths.includes(path)) {
        targetPaths.push(path)
      }
    }
    const isWrite = previous?.isWrite === true || isWriteTool(toolKind, toolName)
    this.actions.delete(callId)
    this.actions.set(callId, {
      toolCallId: callId,
      toolKind,
      toolName,
      title,
      status,
      targetPaths,
      isWrite
    })
    while (this.actions.size > MAX_TRACKED_ACTIONS) {
      const oldest = this.actions.keys().next().value
      if (oldest === undefined) {
        break
      }
      this.actions.delete(oldest)
    }
    if (isWrite && status === 'completed') {
      for (const path of targetPaths) {
        const existingIndex = this.writtenPaths.indexOf(path)
        if (existingIndex !== -1) {
          this.writtenPaths.splice(existingIndex, 1)
        }
        this.writtenPaths.push(path)
        if (this.writtenPaths.length > MAX_RECENT_WRITTEN_PATHS) {
          this.writtenPaths.shift()
        }
      }
    }
  }

  snapshot(options?: {
    excludeToolCallId?: string
    scratchFolder?: string
  }): ExternalPermissionReviewContext {
    const saved =
      this.savedWindow ??
      (this.firstLiveUserMessage !== undefined
        ? { first: this.firstLiveUserMessage, recent: [] }
        : null)
    const { initialUserMessage, recentUserMessages } = mergeSavedAndLiveUserMessages(
      saved,
      this.liveUserMessages
    )
    const recentActions: ExternalPermissionReviewRecentAction[] = []
    for (const action of this.actions.values()) {
      if (action.toolCallId !== options?.excludeToolCallId) {
        recentActions.push({
          toolKind: action.toolKind,
          toolName: action.toolName,
          title: action.title,
          status: action.status,
          ...(action.targetPaths.length > 0 ? { targetPaths: [...action.targetPaths] } : {})
        })
      }
    }
    const scratchFolder = normalizeSingleLine(options?.scratchFolder, MAX_TARGET_PATH_CHARS)
    const liveAssistantTrimmed = this.liveAssistantText.replace(/\r\n/gu, '\n').trim()
    // Preserve the prior turn's plan if the current turn only streamed a brief status line before asking permission.
    const lastAssistantMessage =
      liveAssistantTrimmed.length >= 80
        ? liveAssistantTrimmed
        : this.previousLiveAssistantText || liveAssistantTrimmed || this.savedLastAssistantMessage
    return {
      ...(initialUserMessage ? { initialUserMessage } : {}),
      recentUserMessages,
      recentActions: recentActions.slice(-MAX_SNAPSHOT_ACTIONS),
      recentWrittenPaths: [...this.writtenPaths],
      ...(this.pinnedPlanAssistantText && this.pinnedPlanAssistantText !== lastAssistantMessage
        ? { approvedPlanMessage: this.pinnedPlanAssistantText }
        : {}),
      ...(lastAssistantMessage ? { lastAssistantMessage } : {}),
      ...(scratchFolder ? { scratchFolder } : {})
    }
  }
}

/** Observes live root-session tool and assistant-message updates for the session's review context tracker. */
export function observeAcpReviewToolUpdate(
  tracker: AcpExternalPermissionReviewContextTracker | undefined,
  providerSessionId: string,
  dialect: Pick<AcpDialect, 'toolName' | 'toolCallAgentId'>,
  update: SessionUpdate
): void {
  if (!tracker) {
    return
  }
  if (
    (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') &&
    dialect.toolCallAgentId?.(providerSessionId, update.toolCallId) === undefined
  ) {
    tracker.observeToolUpdate(update, dialect, update.sessionUpdate === 'tool_call')
    return
  }
  if (
    update.sessionUpdate === 'agent_message_chunk' &&
    update.content.type === 'text' &&
    !('agentId' in update && update.agentId)
  ) {
    tracker.observeAssistantChunk(update.content.text)
  }
}
