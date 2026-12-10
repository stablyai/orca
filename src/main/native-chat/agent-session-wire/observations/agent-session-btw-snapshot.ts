import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'

const MAX_HISTORY_CHARS = 3000
const MAX_LIVE_OUTPUT_CHARS = 2500
const MAX_TOOL_INPUT_CHARS = 280
const MAX_ADAPTER_TAIL_CHARS = 1500
const REDACT_KEY_RE = /token|secret|password|passwd|api[-_]?key|auth|cookie|credential/i

export type BtwInFlightToolSummary = {
  name: string
  state: 'running' | 'pending-approval' | 'pending-question'
  elapsedMs: number
  inputSummary: string
  agentId?: string
}

export type AgentSessionBtwSnapshot = {
  promptContext: string
  inFlightTools: BtwInFlightToolSummary[]
  hasActiveTurn: boolean
}

export function mergeBtwJournalItems(
  journalItems: readonly AgentJournalRenderItem[],
  liveItems: readonly AgentJournalRenderItem[]
): AgentJournalRenderItem[] {
  if (liveItems.length === 0) {
    return [...journalItems]
  }
  const merged = [...journalItems]
  const indexById = new Map<string, number>()
  for (let i = 0; i < merged.length; i += 1) {
    indexById.set(merged[i].itemId, i)
  }
  for (const live of liveItems) {
    const existing = indexById.get(live.itemId)
    if (existing !== undefined) {
      merged[existing] = live
    } else {
      indexById.set(live.itemId, merged.length)
      merged.push(live)
    }
  }
  return merged
}

function truncateTail(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text
  }
  return `...(truncated)\n${text.slice(text.length - maxChars)}`
}

function truncateHead(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text
  }
  return `${text.slice(0, maxChars)}...(truncated)`
}

function sanitizeValue(value: unknown, depth = 0): unknown {
  if (depth > 3) {
    return '[...]'
  }
  if (typeof value === 'string') {
    return truncateHead(value.replace(/\s+/g, ' ').trim(), 160)
  }
  if (Array.isArray(value)) {
    return value.slice(0, 6).map((item) => sanitizeValue(item, depth + 1))
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value).slice(0, 12)) {
      out[key] = REDACT_KEY_RE.test(key) ? '[REDACTED]' : sanitizeValue(entry, depth + 1)
    }
    return out
  }
  return value
}

function formatToolInput(input: unknown): string {
  if (input === undefined || input === null) {
    return ''
  }
  if (typeof input === 'string') {
    return truncateHead(input.replace(/\s+/g, ' ').trim(), MAX_TOOL_INPUT_CHARS)
  }
  try {
    return truncateHead(JSON.stringify(sanitizeValue(input)), MAX_TOOL_INPUT_CHARS)
  } catch {
    return '[unserializable input]'
  }
}

function messageText(item: AgentJournalRenderItem): string {
  if (item.body.kind !== 'message') {
    return ''
  }
  return item.body.blocks
    .map((block) => (block.type === 'text' ? block.text : `[${block.type}]`))
    .join('\n')
    .trim()
}

function summarizeHistoryItem(item: AgentJournalRenderItem): string | null {
  const { body } = item
  if (body.kind === 'message') {
    const text = messageText(item)
    if (!text) {
      return null
    }
    return `[${body.role}] ${truncateHead(text.replace(/\s+/g, ' '), 240)}`
  }
  if (body.kind === 'tool-call') {
    return `[tool ${body.name}: ${body.state}]`
  }
  if (body.kind === 'turn') {
    return `[turn: ${body.state}]`
  }
  return null
}

function formatDuration(ms: number): string {
  if (ms < 1000) {
    return `${ms}ms`
  }
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) {
    return `${seconds}s`
  }
  const minutes = Math.floor(seconds / 60)
  return `${minutes}m ${seconds % 60}s`
}

export function buildAgentSessionBtwSnapshot(input: {
  sessionId: string
  record?: { provider?: string; model?: string; title?: string | null }
  journalItems: readonly AgentJournalRenderItem[]
  liveItems: readonly AgentJournalRenderItem[]
  agentRunning?: boolean
  agentStarting?: boolean
  adapterTail?: string | null
  now?: number
}): AgentSessionBtwSnapshot {
  const now = input.now ?? Date.now()
  const items = mergeBtwJournalItems(input.journalItems, input.liveItems)

  let currentTurnStart = 0
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const body = items[i].body
    if (body.kind === 'message' && body.role === 'user') {
      currentTurnStart = i
      break
    }
  }

  const historyLines = items
    .slice(0, currentTurnStart)
    .map(summarizeHistoryItem)
    .filter((line): line is string => Boolean(line))
  const historyBlock = historyLines.length
    ? truncateTail(historyLines.join('\n'), MAX_HISTORY_CHARS)
    : ''

  const currentItems = items.slice(currentTurnStart)
  const inFlightTools: BtwInFlightToolSummary[] = []
  const currentUserPrompts: string[] = []
  const currentOutputs: string[] = []
  const finishedTurnTools: string[] = []
  let hasRunningTurnItem = false

  for (const item of currentItems) {
    const { body } = item
    if (body.kind === 'turn' && body.state === 'running') {
      hasRunningTurnItem = true
    } else if (body.kind === 'message') {
      const text = messageText(item)
      if (!text) {
        continue
      }
      if (body.role === 'user') {
        currentUserPrompts.push(truncateHead(text, 1200))
      } else {
        currentOutputs.push(`[${body.role}] ${text}`)
      }
    } else if (body.kind === 'tool-call') {
      if (body.state === 'running') {
        inFlightTools.push({
          name: body.name,
          state: 'running',
          elapsedMs: Math.max(0, now - item.observedAt),
          inputSummary: formatToolInput(body.input),
          ...(item.agentId ? { agentId: item.agentId } : {})
        })
      } else {
        finishedTurnTools.push(`- ${body.name} (${body.state})`)
      }
    } else if (
      (body.kind === 'approval' || body.kind === 'question') &&
      body.resolution.state === 'pending'
    ) {
      inFlightTools.push({
        name: body.kind === 'approval' ? `approval:${body.subject?.kind ?? 'request'}` : 'question',
        state: body.kind === 'approval' ? 'pending-approval' : 'pending-question',
        elapsedMs: Math.max(0, now - item.observedAt),
        inputSummary: '',
        ...(item.agentId ? { agentId: item.agentId } : {})
      })
    }
  }

  const hasActiveTurn =
    hasRunningTurnItem ||
    inFlightTools.length > 0 ||
    input.agentRunning === true ||
    input.agentStarting === true

  const sections: string[] = []
  const meta = [
    `Session: ${input.sessionId}`,
    input.record?.provider ? `provider=${input.record.provider}` : '',
    input.record?.model ? `model=${input.record.model}` : '',
    `status=${input.agentStarting ? 'starting' : hasActiveTurn ? 'working' : 'idle'}`
  ]
    .filter(Boolean)
    .join(' | ')
  sections.push(meta)

  if (historyBlock) {
    sections.push(`## Recent Completed Context\n${historyBlock}`)
  }

  if (currentUserPrompts.length > 0) {
    sections.push(`## Current Turn User Prompt\n${currentUserPrompts.join('\n---\n')}`)
  }

  if (inFlightTools.length > 0) {
    const toolLines = inFlightTools.map((tool) => {
      const scope = tool.agentId ? ` [subagent:${tool.agentId}]` : ''
      const args = tool.inputSummary ? ` input=${tool.inputSummary}` : ''
      return `- ${tool.name}${scope} | state=${tool.state} | elapsed=${formatDuration(tool.elapsedMs)}${args}`
    })
    sections.push(`## Active / Pending Tool Calls\n${toolLines.join('\n')}`)
  }

  if (finishedTurnTools.length > 0) {
    sections.push(`## Current Turn Completed Tools\n${finishedTurnTools.slice(-12).join('\n')}`)
  }

  if (currentOutputs.length > 0) {
    sections.push(
      `## Current Turn Partial Thinking / Output\n${truncateTail(currentOutputs.join('\n\n'), MAX_LIVE_OUTPUT_CHARS)}`
    )
  }

  if (input.adapterTail?.trim()) {
    sections.push(
      `## Agent Runtime Log Tail\n${truncateTail(input.adapterTail.trim(), MAX_ADAPTER_TAIL_CHARS)}`
    )
  }

  return {
    promptContext: sections.join('\n\n'),
    inFlightTools,
    hasActiveTurn
  }
}

export function buildBtwQuestionPrompt(
  snapshot: AgentSessionBtwSnapshot,
  question: string
): string {
  return [
    'You are answering an ephemeral side-channel /btw question about the active coding session below.',
    'Rules:',
    '- Answer concisely and directly in plain text/markdown based ONLY on the runtime snapshot below.',
    '- You have NO tools and CANNOT execute commands or modify files.',
    '- If the session is currently running or stuck on a tool call, explicitly mention the active/pending tool(s) and elapsed time.',
    '',
    snapshot.promptContext,
    '',
    `## User /btw Question\n${question.trim()}`
  ].join('\n')
}
