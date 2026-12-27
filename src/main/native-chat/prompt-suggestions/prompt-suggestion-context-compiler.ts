import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { sliceAtCodeUnitLimit } from '../../../shared/text/surrogate-safe-text-slice'
import type { AgentSessionJournalReads } from '../agent-session-journal/journal-reads'
import {
  buildTurnBuckets,
  sanitizeInline,
  type TurnBucket
} from './prompt-suggestion-journal-buckets'

const MAX_CONTEXT_SCAN_ROWS = 400
const MAX_CONTEXT_REPLY_BYTES = 256 * 1024
const MAX_OPENING_GOAL_CHARS = 500
const MAX_RECENT_USER_MESSAGES = 5
const MAX_USER_MESSAGE_CHARS = 350
const MAX_EARLIER_TURN_DIGESTS = 8
const MAX_EARLIER_ASSISTANT_CHARS = 220
const MAX_LATEST_ASSISTANT_HEAD_CHARS = 800
const MAX_LATEST_ASSISTANT_TAIL_CHARS = 2_400
const MAX_FILES_LISTED = 20
const MAX_COMMANDS_LISTED = 8
const MAX_DECISIONS_LISTED = 6
const MAX_TOTAL_CONTEXT_CHARS = 12_500

export type PromptSuggestionContextInput = {
  items: readonly AgentJournalRenderItem[]
  threadGoal?: string | null
  workspaceLabel?: string | null
  /** Include a completed turn sent by another agent, for a Claude process started without native suggestions. */
  allowAgentAuthoredPrompt?: boolean
}

export type CompiledPromptSuggestionContext = {
  conversationStateXml: string
  lastUserPrompt: string
  latestTurnId: string | null
  hasPendingInteraction: boolean
}

function escapeXmlDelimiter(text: string): string {
  return text.replaceAll(/<\/\s*conversation_state\b/gi, '<\\/conversation_state')
}

/** Keeps the opening context and the full closing tail where agents propose next steps. */
function preserveHeadAndTail(text: string, headLimit: number, tailLimit: number): string {
  const trimmed = text.trim()
  if (trimmed.length <= headLimit + tailLimit + 32) {
    return trimmed
  }
  const head = sliceAtCodeUnitLimit(trimmed, headLimit).trimEnd()
  const tailStart = Math.max(head.length, trimmed.length - tailLimit)
  let tail = trimmed.slice(tailStart)
  if (tail.length > 0 && tail.charCodeAt(0) >= 0xdc00 && tail.charCodeAt(0) <= 0xdfff) {
    tail = tail.slice(1)
  }
  return `${head}\n[\u2026 truncated \u2026]\n${tail.trimStart()}`
}

function summarizeEarlierTurn(turn: TurnBucket, index: number): string {
  const user = sanitizeInline(turn.userText || '(continued)', 110)
  const facts: string[] = []
  if (turn.filesChanged.size > 0) {
    facts.push(`edited ${turn.filesChanged.size} file${turn.filesChanged.size === 1 ? '' : 's'}`)
  }
  const failedCmds = turn.commands.filter((c) => c.status.startsWith('failed')).length
  if (failedCmds > 0) {
    facts.push(`${failedCmds} command failed`)
  } else if (turn.commands.length > 0) {
    facts.push(`ran ${turn.commands.length} cmd${turn.commands.length === 1 ? '' : 's'}`)
  }
  const replyTail = turn.assistantParts.join('\n').trim()
  if (replyTail) {
    facts.push(sanitizeInline(replyTail, MAX_EARLIER_ASSISTANT_CHARS))
  }
  return `- Turn ${index + 1}: user="${user}" -> ${facts.join('; ') || 'completed'}`
}

export function compilePromptSuggestionContext(
  input: PromptSuggestionContextInput
): CompiledPromptSuggestionContext | null {
  const { turns, activePlanSteps, hasPendingInteraction } = buildTurnBuckets(input.items, {
    allowAgentAuthoredPrompt: input.allowAgentAuthoredPrompt === true
  })
  const humanTurns = turns.filter((turn) => turn.userText.length > 0)
  const latest = humanTurns.at(-1)
  if (!latest) {
    return null
  }
  const latestReply = latest.assistantParts.join('\n\n').trim()
  if (!latestReply && latest.filesChanged.size === 0 && latest.commands.length === 0) {
    return null
  }

  const openingGoal = humanTurns[0]?.userText ?? ''
  const lastUserPrompt = latest.userText

  const lines: string[] = [
    ...(input.workspaceLabel?.trim()
      ? [`workspace: ${sanitizeInline(input.workspaceLabel, 120)}`]
      : []),
    ...(openingGoal
      ? [`opening_goal: ${sanitizeInline(openingGoal, MAX_OPENING_GOAL_CHARS)}`]
      : []),
    ...(input.threadGoal?.trim() ? [`thread_goal: ${sanitizeInline(input.threadGoal, 300)}`] : [])
  ]
  const earlierCutoff = Math.max(0, humanTurns.length - 4)
  if (earlierCutoff > 0) {
    lines.push('earlier_turns:')
    for (let i = Math.max(0, earlierCutoff - MAX_EARLIER_TURN_DIGESTS); i < earlierCutoff; i += 1) {
      lines.push(summarizeEarlierTurn(humanTurns[i], i))
    }
  }
  const recentUserTurns = humanTurns.slice(-MAX_RECENT_USER_MESSAGES)
  if (recentUserTurns.length > 0) {
    lines.push(
      'recent_user_messages:',
      ...recentUserTurns.map(
        (turn) => `- ${JSON.stringify(sanitizeInline(turn.userText, MAX_USER_MESSAGE_CHARS))}`
      )
    )
  }
  if (activePlanSteps.length > 0) {
    lines.push(`plan_steps: [${activePlanSteps.join(', ')}]`)
  }

  lines.push('latest_turn:')
  const files = [...latest.filesChanged].slice(0, MAX_FILES_LISTED)
  lines.push(`  files_changed: ${files.length > 0 ? `[${files.join(', ')}]` : 'none'}`)

  const commands = latest.commands.slice(-MAX_COMMANDS_LISTED)
  if (commands.length === 0) {
    lines.push('  commands_run: none')
  } else {
    lines.push('  commands_run:')
    for (const entry of commands) {
      lines.push(`    - cmd: ${JSON.stringify(entry.cmd)} | status: ${entry.status}`)
      if (entry.errorTail) {
        lines.push(`      error_tail: ${JSON.stringify(entry.errorTail)}`)
      }
    }
  }

  const decisions = latest.decisions.slice(-MAX_DECISIONS_LISTED)
  if (decisions.length > 0) {
    lines.push('  user_decisions:')
    for (const decision of decisions) {
      lines.push(`    - ${decision}`)
    }
  }

  let replySection = ''
  if (latestReply) {
    const boundedReply = preserveHeadAndTail(
      latestReply,
      MAX_LATEST_ASSISTANT_HEAD_CHARS,
      MAX_LATEST_ASSISTANT_TAIL_CHARS
    )
    const replyLines = ['  latest_assistant_reply: |']
    for (const replyLine of boundedReply.split(/\r?\n/)) {
      replyLines.push(`    ${replyLine}`)
    }
    const rawReplySection = escapeXmlDelimiter(replyLines.join('\n'))
    replySection =
      rawReplySection.length <= MAX_TOTAL_CONTEXT_CHARS
        ? rawReplySection
        : preserveHeadAndTail(
            rawReplySection,
            Math.floor(MAX_TOTAL_CONTEXT_CHARS * 0.25),
            Math.floor(MAX_TOTAL_CONTEXT_CHARS * 0.7)
          )
  }

  const prefixSection = escapeXmlDelimiter(lines.join('\n'))
  // Reserve full space for latest_assistant_reply (head + tail) before trimming earlier sections.
  const prefixBudget = replySection
    ? Math.max(0, MAX_TOTAL_CONTEXT_CHARS - replySection.length - 1)
    : MAX_TOTAL_CONTEXT_CHARS
  const boundedPrefix =
    prefixSection.length <= prefixBudget
      ? prefixSection
      : sliceAtCodeUnitLimit(prefixSection, prefixBudget)
  const boundedBody =
    boundedPrefix && replySection
      ? `${boundedPrefix}\n${replySection}`
      : replySection || boundedPrefix
  const conversationStateXml = `<conversation_state>\n${boundedBody}\n</conversation_state>`

  return {
    conversationStateXml,
    lastUserPrompt,
    latestTurnId: turns.at(-1)?.turnId ?? latest.turnId,
    hasPendingInteraction
  }
}

export async function readAndCompilePromptSuggestionContext(
  reads: Pick<AgentSessionJournalReads, 'continuationContext' | 'threadGoalSource'>,
  options?: {
    workspaceLabel?: string | null
    signal?: AbortSignal
    allowAgentAuthoredPrompt?: boolean
  }
): Promise<CompiledPromptSuggestionContext | null> {
  const [continuation, goalSource] = await Promise.all([
    reads.continuationContext(
      {
        beforeFence: Number.MAX_SAFE_INTEGER,
        excludeSubmission: '',
        maxReplyBytes: MAX_CONTEXT_REPLY_BYTES,
        excludeStatus: true,
        maxScanRows: MAX_CONTEXT_SCAN_ROWS
      },
      options?.signal
    ),
    reads.threadGoalSource().catch(() => null)
  ])
  const threadGoal = goalSource?.goal?.status === 'active' ? goalSource.goal.objective : null
  return compilePromptSuggestionContext({
    items: continuation.items,
    threadGoal,
    workspaceLabel: options?.workspaceLabel,
    ...(options?.allowAgentAuthoredPrompt ? { allowAgentAuthoredPrompt: true } : {})
  })
}
