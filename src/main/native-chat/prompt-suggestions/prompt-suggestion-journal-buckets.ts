import { isRootAgentJournalItem } from '../../../shared/agent-session/journal/agent-session-journal-producer'
import type {
  AgentJournalApprovalItem,
  AgentJournalDiffItem,
  AgentJournalMessageItem,
  AgentJournalQuestionItem,
  AgentJournalRenderItem,
  AgentJournalToolCallItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { sliceAtCodeUnitLimit } from '../../../shared/text/surrogate-safe-text-slice'
import {
  extractUserMessagePlainText,
  isHumanPromptMessage
} from '../../../shared/native-chat/prompt-suggestions/prompt-suggestion-eligibility'

const MAX_COMMAND_CHARS = 180
const MAX_ERROR_TAIL_CHARS = 400
const MAX_PLAN_STEPS = 12

export type TurnBucket = {
  turnId: string | null
  userMessage: AgentJournalMessageItem | null
  userText: string
  assistantParts: string[]
  filesChanged: Set<string>
  commands: { cmd: string; status: string; errorTail?: string }[]
  planSteps: string[]
  decisions: string[]
}

export function sanitizeInline(text: string, maxChars: number): string {
  const collapsed = text.replaceAll(/\s+/g, ' ').trim()
  if (collapsed.length <= maxChars) {
    return collapsed
  }
  return `${sliceAtCodeUnitLimit(collapsed, Math.max(1, maxChars - 1))}…`
}

function createTurnBucket(turnId: string | null): TurnBucket {
  return {
    turnId,
    userMessage: null,
    userText: '',
    assistantParts: [],
    filesChanged: new Set(),
    commands: [],
    planSteps: [],
    decisions: []
  }
}

function extractMessageText(message: AgentJournalMessageItem): string {
  const parts: string[] = []
  for (const block of message.blocks) {
    if (block.type === 'text' && block.text.trim()) {
      parts.push(block.text.trim())
    }
  }
  return parts.join('\n').trim()
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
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

function extractToolCommand(tool: AgentJournalToolCallItem): string | null {
  if (!isObjectRecord(tool.input)) {
    return null
  }
  return readStringField(tool.input, ['command', 'CommandLine', 'cmd', 'script'])
}

function extractEditedPath(tool: AgentJournalToolCallItem): string | null {
  if (!/(?:edit|write|patch|replace|create_file|apply_diff|multiedit)/i.test(tool.name)) {
    return null
  }
  if (!isObjectRecord(tool.input)) {
    return null
  }
  return readStringField(tool.input, [
    'path',
    'Path',
    'file_path',
    'filePath',
    'TargetFile',
    'target_file'
  ])
}

function extractPlanSteps(tool: AgentJournalToolCallItem): string[] | null {
  if (!/(?:update_steps|todo|plan)/i.test(tool.name)) {
    return null
  }
  if (!isObjectRecord(tool.input)) {
    return null
  }
  const rawList = tool.input.steps ?? tool.input.todos ?? tool.input.entries
  if (!Array.isArray(rawList) || rawList.length === 0) {
    return null
  }
  const steps: string[] = []
  for (const item of rawList.slice(0, MAX_PLAN_STEPS)) {
    if (!isObjectRecord(item)) {
      continue
    }
    const title = readStringField(item, ['title', 'content', 'step', 'text'])
    if (!title) {
      continue
    }
    const status = readStringField(item, ['status', 'state']) ?? 'pending'
    steps.push(`${sanitizeInline(title, 100)} (${status})`)
  }
  return steps.length > 0 ? steps : null
}

function extractOutputTail(tool: AgentJournalToolCallItem): string | undefined {
  const head = tool.output?.head?.trim()
  if (!head) {
    return undefined
  }
  const lines = head.split(/\r?\n/).filter((line) => line.trim().length > 0)
  return sanitizeInline(lines.slice(-6).join(' | '), MAX_ERROR_TAIL_CHARS)
}

function recordDiffPaths(bucket: TurnBucket, diff: AgentJournalDiffItem): void {
  if (diff.paths?.length) {
    for (const filePath of diff.paths) {
      if (filePath.trim()) {
        bucket.filesChanged.add(filePath.trim())
      }
    }
    return
  }
  if (diff.path.trim() && !/^\d+\s+files?$/i.test(diff.path.trim())) {
    bucket.filesChanged.add(diff.path.trim())
  }
}

function recordApprovalDecision(bucket: TurnBucket, approval: AgentJournalApprovalItem): void {
  if (approval.resolution.state === 'pending') {
    return
  }
  const label = approval.displayName ?? approval.toolName ?? approval.title
  const chosen = approval.options.find((opt) => opt.id === approval.resolution.selectedOptionId)
  const outcome =
    approval.resolution.state === 'cancelled'
      ? 'cancelled'
      : chosen?.intent?.startsWith('reject')
        ? `declined (${chosen.label})`
        : (chosen?.label ?? approval.resolution.state)
  const feedback = approval.resolution.feedback?.trim()
    ? ` — user note: "${sanitizeInline(approval.resolution.feedback, 140)}"`
    : ''
  bucket.decisions.push(`approval[${sanitizeInline(label, 60)}]: ${outcome}${feedback}`)
}

function recordQuestionDecision(bucket: TurnBucket, question: AgentJournalQuestionItem): void {
  if (question.resolution.state === 'pending') {
    return
  }
  const answerSummary = question.resolution.answers?.length
    ? question.resolution.answers
        .map((ans) => [ans.optionIds.join(', '), ans.other?.trim()].filter(Boolean).join(' / '))
        .filter(Boolean)
        .join('; ')
    : (question.options.find((opt) => opt.id === question.resolution.selectedOptionId)?.label ??
      question.resolution.state)
  if (answerSummary) {
    bucket.decisions.push(
      `question[${sanitizeInline(question.question, 70)}]: ${sanitizeInline(answerSummary, 140)}`
    )
  }
}

export function buildTurnBuckets(items: readonly AgentJournalRenderItem[]): {
  turns: TurnBucket[]
  hasPendingInteraction: boolean
} {
  const turns: TurnBucket[] = []
  let current: TurnBucket | null = null
  let hasPendingInteraction = false

  const ensureBucket = (): TurnBucket => {
    if (!current) {
      current = createTurnBucket(null)
      turns.push(current)
    }
    return current
  }

  for (const item of items) {
    if (!isRootAgentJournalItem(item)) {
      continue
    }
    const body = item.body
    const turn = readAgentJournalTurn(body)
    if (turn) {
      if (current && !current.turnId) {
        current.turnId = turn.turnId
      }
      continue
    }
    if (body.kind === 'message') {
      if (body.role === 'user') {
        if (isHumanPromptMessage(body)) {
          current = createTurnBucket(null)
          current.userMessage = body
          current.userText = extractUserMessagePlainText(body)
          turns.push(current)
        }
      } else if (body.role === 'assistant') {
        const text = extractMessageText(body)
        if (text) {
          ensureBucket().assistantParts.push(text)
        }
      }
      continue
    }
    if (body.kind === 'diff') {
      recordDiffPaths(ensureBucket(), body)
      continue
    }
    if (body.kind === 'tool-call') {
      const bucket = ensureBucket()
      const editedPath = extractEditedPath(body)
      if (editedPath) {
        bucket.filesChanged.add(editedPath)
      }
      const planSteps = extractPlanSteps(body)
      if (planSteps) {
        bucket.planSteps = planSteps
      }
      const cmd = extractToolCommand(body)
      if (cmd) {
        const failed =
          body.state === 'failed' || (body.exitCode !== undefined && body.exitCode !== 0)
        const status = failed
          ? `failed${body.exitCode !== undefined ? ` (exit ${body.exitCode})` : ''}`
          : body.state
        bucket.commands.push({
          cmd: sanitizeInline(cmd, MAX_COMMAND_CHARS),
          status,
          ...(failed ? { errorTail: extractOutputTail(body) } : {})
        })
      }
      continue
    }
    if (body.kind === 'approval') {
      if (body.resolution.state === 'pending') {
        hasPendingInteraction = true
      } else {
        recordApprovalDecision(ensureBucket(), body)
      }
      continue
    }
    if (body.kind === 'question') {
      if (body.resolution.state === 'pending') {
        hasPendingInteraction = true
      } else {
        recordQuestionDecision(ensureBucket(), body)
      }
    }
  }

  return { turns, hasPendingInteraction }
}
