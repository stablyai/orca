// Text normalization, SHA-256 prompt matching (with ride-along paragraph tolerance), and message text extraction.

import { createHash } from 'node:crypto'
import { agentJournalItemKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { isAntigravityReconcileContextPrefix } from '../../shared/agent-session/view/messages/antigravity-orca-context-prefix'
import {
  boundInlineText,
  type JournalPayloadLimits
} from '../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import type { HistoryCatchUpPlan } from '../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import { createHistoryCatchUpBatches } from '../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up-batches'
import type {
  AntigravityJournalTurn,
  AntigravityTranscriptTurn
} from './antigravity-transcript-turn-matching'

const FILE_REF_TOKEN = /^@(?:"(?:\\"|[^"])*"|'[^']*'|\S+)/
const TRAILING_FILE_REF_TOKEN = /(?:^|\s)@(?:"(?:\\"|[^"])*"|'[^']*'|\S+)$/
const MAX_FILE_REF_STRIP_STEPS = 8

export function normalizeAntigravityText(text: string): string {
  return text.replace(/\r\n?/g, '\n').trim()
}

export function digestAntigravityText(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

const LEADING_SLASH_COMMANDS = /^(?:\/\S+\s+)+(?=\S)/

/** agy records a prompt's leading slash commands as `/a /b rest`, dropping the composer's extra whitespace. */
function agyRecordedSlashCommandPrompt(text: string): string | null {
  const rewritten = text.replace(LEADING_SLASH_COMMANDS, (lead) => lead.replace(/\s+/g, ' '))
  return rewritten === text ? null : rewritten
}

export function antigravityJournalPrompt(userItemId: string | null, text: string) {
  const normalized = normalizeAntigravityText(text)
  const agyPrompt = agyRecordedSlashCommandPrompt(normalized)
  return {
    userTextDigest: userItemId !== null ? digestAntigravityText(normalized) : null,
    userTextLength: normalized.length,
    agyRecordedPrompt:
      agyPrompt === null
        ? null
        : { digest: digestAntigravityText(agyPrompt), length: agyPrompt.length },
    userTextEmpty: normalized.length === 0
  }
}

/**
 * Matches an exact normalized prompt or one prefixed with Orca ride-along paragraphs (`\n\n`),
 * such as saved chat history, provider handoff, stopped-history carry, automation notes, or bot context.
 * Attachment sends may join prepended blocks with a single `\n`. Pre-#60026 transcripts may also
 * glue recognized Orca context blocks directly onto the prompt with no separator.
 */
export function matchesAntigravityPromptText(
  transcriptText: string,
  journalDigest: string,
  journalLength: number,
  allowSingleNewline = false
): boolean {
  if (journalLength === 0) {
    return transcriptText.length === 0
  }
  if (transcriptText.length < journalLength) {
    return false
  }
  if (transcriptText.length === journalLength) {
    return digestAntigravityText(transcriptText) === journalDigest
  }
  const offset = transcriptText.length - journalLength
  const hasBoundary = allowSingleNewline
    ? offset >= 1 && transcriptText[offset - 1] === '\n'
    : offset >= 2 && transcriptText.startsWith('\n\n', offset - 2)
  if (!hasBoundary && !isAntigravityReconcileContextPrefix(transcriptText, offset)) {
    return false
  }
  return digestAntigravityText(transcriptText.slice(offset)) === journalDigest
}

/**
 * Matches an attachment-bearing prompt after peeling leading/trailing `@path` tokens emitted by
 * ACP image-ref formatting one step at a time, so the user's own `@file` mentions are preserved.
 */
export function matchesAntigravityAttachmentPromptText(
  transcriptText: string,
  journalDigest: string,
  journalLength: number
): boolean {
  const seen = new Set<string>([transcriptText])
  const queue: string[] = [transcriptText]
  while (queue.length > 0 && seen.size <= MAX_FILE_REF_STRIP_STEPS * 2) {
    const current = queue.shift()!
    if (matchesAntigravityPromptText(current, journalDigest, journalLength, true)) {
      return true
    }
    const lead = FILE_REF_TOKEN.exec(current)
    if (lead && (lead[0].length === current.length || /^\s/.test(current.slice(lead[0].length)))) {
      const next = normalizeAntigravityText(current.slice(lead[0].length))
      if (next.length >= journalLength && !seen.has(next)) {
        seen.add(next)
        queue.push(next)
      }
    }
    const trail = TRAILING_FILE_REF_TOKEN.exec(current)
    if (trail) {
      const next = normalizeAntigravityText(current.slice(0, trail.index))
      if (next.length >= journalLength && !seen.has(next)) {
        seen.add(next)
        queue.push(next)
      }
    }
  }
  return false
}

export function extractAntigravityMessageText(
  body: AgentJournalItemBody,
  transformText?: (text: string) => string
): {
  text: string
  hasNonText: boolean
} {
  if (body.kind !== 'message') {
    return { text: '', hasNonText: false }
  }
  const texts: string[] = []
  let hasNonText = false
  for (const block of body.blocks) {
    if (block.type === 'text') {
      const text = transformText ? transformText(block.text) : block.text
      if (text.length > 0) {
        texts.push(text)
      }
    } else {
      hasNonText = true
    }
  }
  return { text: normalizeAntigravityText(texts.join('\n')), hasNonText }
}

export function extractAntigravityBoundedMessageText(
  body: AgentJournalItemBody,
  limits: JournalPayloadLimits
): string {
  return extractAntigravityMessageText(
    body,
    body.kind === 'message' && body.role === 'assistant'
      ? (text) => boundInlineText(text, limits).text
      : undefined
  ).text
}

/** Normalize imported prompts and record a verified retry before importing later steps. */
export async function planAntigravityStepRevisions(input: {
  providerSessionId: string
  epoch: string
  sequence: number
  journalTurns: readonly AntigravityJournalTurn[]
  transcriptTurns: readonly AntigravityTranscriptTurn[]
  matchedPrefix: number
  keptStepRevisions: ReadonlyMap<string, { revision: number; bodyDigest: string }>
  check: () => void
}): Promise<HistoryCatchUpPlan[]> {
  const batches = createHistoryCatchUpBatches(() => {})
  for (let index = 0; index < input.matchedPrefix; index++) {
    input.check()
    const retry = input.journalTurns[index]?.retryRevision
    if (retry) {
      batches.revise(retry.mutation, retry.expected)
      await batches.pause()
    }
    const step = input.transcriptTurns[index]?.user
    if (!step?.contextStripped || !input.journalTurns[index]?.importedOnly) {
      continue
    }
    const identity = {
      provider: 'legacy',
      agent: 'antigravity',
      sessionId: input.providerSessionId,
      recordId: step.recordId
    } as const
    const key = agentJournalItemKey(identity)
    const kept =
      input.journalTurns[index]?.userItemId === key ? input.keptStepRevisions.get(key) : undefined
    if (!kept || kept.bodyDigest === step.bodyDigest) {
      continue
    }
    batches.revise(
      {
        kind: 'item',
        identity,
        body: step.body,
        turnScope: AGENT_JOURNAL_THREAD_SCOPE,
        ownerFence: 0,
        ...(step.observedAt !== undefined ? { observedAt: step.observedAt } : {}),
        echoOf: null
      },
      { canonicalItemId: key, revision: kept.revision }
    )
    await batches.pause()
  }
  return batches.size > 0
    ? batches.finish('antigravity-transcript-import', [
        input.epoch,
        input.sequence,
        input.providerSessionId,
        'normalize'
      ])
    : []
}
