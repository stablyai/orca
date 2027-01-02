import { isRootAgentJournalItem } from '../../../shared/agent-session/journal/agent-session-journal-producer'
import type * as Journal from '../../../shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { legacyAgentSessionQuestionAnswers } from '../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import { journalTaskList } from '#shared/agent-session/journal/agent-session-journal-task-list'
import { readAntigravityPlanFrame } from '../../../shared/native-chat/input/task-lists/native-chat-task-list-frames'
import { sliceAtCodeUnitLimit } from '../../../shared/text/surrogate-safe-text-slice'
import {
  extractUserMessagePlainText,
  isHumanPromptMessage
} from '../../../shared/native-chat/prompt-suggestions/prompt-suggestion-eligibility'
import { isPlainRecord } from '../../../shared/validation/plain-record'

const MAX_COMMAND_CHARS = 180
const MAX_ERROR_TAIL_CHARS = 400
const MAX_PLAN_STEPS = 12
const MAX_FILE_PATH_CHARS = 220

export type TurnBucket = {
  turnId: string | null
  userMessage: Journal.AgentJournalMessageItem | null
  userText: string
  assistantParts: string[]
  filesChanged: Set<string>
  commands: { cmd: string; status: string; errorTail?: string }[]
  decisions: string[]
}

export function sanitizeInline(text: string, maxChars: number): string {
  const collapsed = text.replaceAll(/\s+/g, ' ').trim()
  return collapsed.length <= maxChars
    ? collapsed
    : `${sliceAtCodeUnitLimit(collapsed, Math.max(1, maxChars - 1))}\u2026`
}

function createTurnBucket(turnId: string | null): TurnBucket {
  return {
    turnId,
    userMessage: null,
    userText: '',
    assistantParts: [],
    filesChanged: new Set(),
    commands: [],
    decisions: []
  }
}

function extractMessageText(message: Journal.AgentJournalMessageItem): string {
  return message.blocks
    .flatMap((block) => (block.type === 'text' && block.text.trim() ? [block.text.trim()] : []))
    .join('\n')
}

function readStringField(record: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'string' && value.trim()) {
      return value.trim()
    }
  }
  return null
}

function readToolInputRecord(input: unknown): Record<string, unknown> | null {
  if (isPlainRecord(input)) {
    return input
  }
  if (typeof input !== 'string' || !input.trim().startsWith('{')) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(input)
    return isPlainRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

const EDIT_TOOL_NAME_RE = /(?:edit|write|patch|replace|create_file|apply_diff|multiedit)/i
const EDIT_PATH_KEYS = ['path', 'Path', 'file_path', 'filePath', 'TargetFile', 'target_file']
const COMMAND_KEYS = ['command', 'CommandLine', 'cmd', 'script']

function extractToolCommand(tool: Journal.AgentJournalToolCallItem): string | null {
  const input = readToolInputRecord(tool.input)
  return input ? readStringField(input, COMMAND_KEYS) : null
}

function extractEditedPath(tool: Journal.AgentJournalToolCallItem): string | null {
  if (tool.state === 'failed' || !EDIT_TOOL_NAME_RE.test(tool.name)) {
    return null
  }
  const input = readToolInputRecord(tool.input)
  const path = input ? readStringField(input, EDIT_PATH_KEYS) : null
  return path ? sanitizeInline(path, MAX_FILE_PATH_CHARS) : null
}

function applyPlanToolCall(
  activePlans: Map<string, string[]>,
  itemId: string,
  tool: Journal.AgentJournalToolCallItem
): void {
  const normalized = tool.state === 'failed' ? null : journalTaskList(itemId, tool)
  if (!normalized) {
    return
  }
  const key = normalized.planId ?? ''
  activePlans.delete(key)
  if (normalized.tasks.length > 0) {
    const isOpen = (status: string): boolean => status !== 'completed' && status !== 'skipped'
    let closedBudget = Math.max(
      0,
      MAX_PLAN_STEPS - normalized.tasks.filter((task) => isOpen(task.status)).length
    )
    const selected = normalized.tasks
      .filter((task) => isOpen(task.status) || closedBudget-- > 0)
      .slice(0, MAX_PLAN_STEPS)
    activePlans.set(
      key,
      selected.map((task) => `${sanitizeInline(task.content, 100)} (${task.status})`)
    )
  }
}

function applyPlanStatusFrame(
  activePlans: Map<string, string[]>,
  itemId: string,
  status: Journal.AgentJournalStatusItem
): void {
  const parsed = readAntigravityPlanFrame(status.providerFrame)
  if (!parsed) {
    return
  }
  if (parsed.kind === 'removed') {
    activePlans.delete(parsed.planId)
    return
  }
  applyPlanToolCall(activePlans, itemId, {
    kind: 'tool-call',
    name: 'update_steps',
    state: 'completed',
    input: parsed.input
  })
}

function extractOutputTail(tool: Journal.AgentJournalToolCallItem): string | undefined {
  const head = tool.output?.head?.trim()
  if (!head) {
    return undefined
  }
  const lines = head.split(/\r?\n/).filter((line) => line.trim().length > 0)
  return sanitizeInline(lines.slice(-6).join(' | '), MAX_ERROR_TAIL_CHARS) || undefined
}

function recordDiffPaths(bucket: TurnBucket, diff: Journal.AgentJournalDiffItem): void {
  const paths = diff.paths?.length
    ? diff.paths
    : /^\d+\s+files?$/i.test(diff.path.trim())
      ? []
      : [diff.path]
  for (const filePath of paths) {
    if (filePath.trim()) {
      bucket.filesChanged.add(sanitizeInline(filePath, MAX_FILE_PATH_CHARS))
    }
  }
}

function recordApprovalDecision(
  bucket: TurnBucket,
  approval: Journal.AgentJournalApprovalItem
): void {
  const label = approval.displayName ?? approval.toolName ?? approval.title
  const chosen = approval.options.find((opt) => opt.id === approval.resolution.selectedOptionId)
  const outcome =
    approval.resolution.state === 'cancelled'
      ? 'cancelled'
      : chosen?.intent?.startsWith('reject')
        ? `declined (${chosen.label})`
        : (chosen?.label ?? approval.resolution.state)
  const feedback = approval.resolution.feedback?.trim()
    ? ` - user note: "${sanitizeInline(approval.resolution.feedback, 140)}"`
    : ''
  bucket.decisions.push(`approval[${sanitizeInline(label, 60)}]: ${outcome}${feedback}`)
}

function recordQuestionDecision(
  bucket: TurnBucket,
  question: Journal.AgentJournalQuestionItem
): void {
  const { resolution } = question
  const answers = resolution.answers?.length
    ? resolution.answers
    : resolution.state !== 'cancelled' && resolution.selectedOptionId
      ? legacyAgentSessionQuestionAnswers(question, resolution.selectedOptionId)
      : null
  let recorded = false
  for (const ans of answers ?? []) {
    const sub = question.questions?.find((entry) => entry.id === ans.questionId)
    const options = sub?.options ?? question.options
    const labels = ans.optionIds.map((id) => options.find((opt) => opt.id === id)?.label ?? id)
    const summary = [...labels, ans.other?.trim()].filter(Boolean).join(' / ')
    if (summary) {
      bucket.decisions.push(
        `question[${sanitizeInline(sub?.question ?? question.question, 70)}]: ${sanitizeInline(summary, 140)}`
      )
      recorded = true
    }
  }
  if (recorded) {
    return
  }
  const fallback =
    resolution.state === 'cancelled'
      ? 'cancelled'
      : (question.options.find((opt) => opt.id === resolution.selectedOptionId)?.label ??
        resolution.state)
  if (fallback) {
    bucket.decisions.push(
      `question[${sanitizeInline(question.question, 70)}]: ${sanitizeInline(fallback, 140)}`
    )
  }
}

function recordToolCall(
  bucket: TurnBucket,
  activePlans: Map<string, string[]>,
  itemId: string,
  body: Journal.AgentJournalToolCallItem
): void {
  const editedPath = extractEditedPath(body)
  if (editedPath) {
    bucket.filesChanged.add(editedPath)
  }
  applyPlanToolCall(activePlans, itemId, body)
  const cmd = extractToolCommand(body)
  if (!cmd) {
    return
  }
  const failed = body.state === 'failed' || (body.exitCode !== undefined && body.exitCode !== 0)
  const status = failed
    ? `failed${body.exitCode !== undefined ? ` (exit ${body.exitCode})` : ''}`
    : body.state
  bucket.commands.push({
    cmd: sanitizeInline(cmd, MAX_COMMAND_CHARS),
    status,
    ...(failed ? { errorTail: extractOutputTail(body) } : {})
  })
}

export function buildTurnBuckets(
  items: readonly Journal.AgentJournalRenderItem[],
  options?: { allowAgentAuthoredPrompt?: boolean }
): {
  turns: TurnBucket[]
  activePlanSteps: string[]
  hasPendingInteraction: boolean
} {
  const turns: TurnBucket[] = []
  const activePlans = new Map<string, string[]>()
  let hasPendingInteraction = false

  const pushBucket = (turnId: string | null): TurnBucket => {
    const bucket = createTurnBucket(turnId)
    turns.push(bucket)
    return bucket
  }
  const latest = (): TurnBucket | undefined => turns.at(-1)
  const ensureBucket = (): TurnBucket => latest() ?? pushBucket(null)
  const isEmpty = (b: TurnBucket): boolean =>
    !b.userMessage &&
    !b.assistantParts.length &&
    !b.commands.length &&
    !b.filesChanged.size &&
    !b.decisions.length

  for (const item of items) {
    if (!isRootAgentJournalItem(item)) {
      continue
    }
    const { body } = item
    const turn = readAgentJournalTurn(body)
    if (turn) {
      const cur = latest()
      if (cur && !cur.turnId) {
        cur.turnId = turn.turnId
      } else if (!cur || cur.turnId !== turn.turnId) {
        pushBucket(turn.turnId)
      }
      continue
    }
    if (body.kind === 'status') {
      applyPlanStatusFrame(activePlans, item.itemId, body)
    } else if (body.kind === 'message' && body.role === 'user') {
      if (body.sentAs === 'goal') {
        continue
      }
      const cur = latest()
      const target = !cur || !isEmpty(cur) ? pushBucket(null) : cur
      if (isHumanPromptMessage(body, options?.allowAgentAuthoredPrompt === true)) {
        target.userMessage = body
        target.userText = extractUserMessagePlainText(body)
      }
    } else if (body.kind === 'message' && body.role === 'assistant') {
      const text = extractMessageText(body)
      if (text) {
        ensureBucket().assistantParts.push(text)
      }
    } else if (body.kind === 'diff') {
      recordDiffPaths(ensureBucket(), body)
    } else if (body.kind === 'tool-call') {
      recordToolCall(ensureBucket(), activePlans, item.itemId, body)
    } else if (body.kind === 'approval' || body.kind === 'question') {
      if (body.resolution.state === 'pending') {
        hasPendingInteraction = true
      } else if (body.kind === 'approval') {
        recordApprovalDecision(ensureBucket(), body)
      } else {
        recordQuestionDecision(ensureBucket(), body)
      }
    }
  }
  return { turns, activePlanSteps: [...activePlans.values()].at(-1) ?? [], hasPendingInteraction }
}
