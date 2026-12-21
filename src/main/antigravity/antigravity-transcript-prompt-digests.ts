// Text normalization, SHA-256 prompt matching (with ride-along paragraph tolerance), and message text extraction.

import { createHash } from 'node:crypto'
import { workerApprovalPrompt } from '../runtime/orchestration/workers/approvals/worker-approval-prompt'
import { agentJournalItemKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem,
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

export type AntigravityPromptMatchCache = {
  candidatesByTurn: WeakMap<AntigravityTranscriptTurn, readonly string[]>
  pairMatches: WeakMap<AntigravityJournalTurn, WeakMap<AntigravityTranscriptTurn, boolean>>
  digests: Map<string, Map<number, string>>
  contextPrefixes: Map<string, Map<number, boolean>>
  budget?: { comparisonsLeft: number; workBytesLeft: number; exceeded: boolean }
}

export const createAntigravityPromptMatchCache = (): AntigravityPromptMatchCache => ({
  candidatesByTurn: new WeakMap(),
  pairMatches: new WeakMap(),
  digests: new Map(),
  contextPrefixes: new Map()
})

export function transcriptPromptCandidates(
  turn: AntigravityTranscriptTurn,
  cache?: AntigravityPromptMatchCache
): readonly string[] {
  const cached = cache?.candidatesByTurn.get(turn)
  if (cached || !turn.user) {
    return cached ?? []
  }
  const u = turn.user
  const list = [
    ...new Set(
      [u.fullText, u.boundedText, u.rawBoundedText, u.altFullText].filter((s) => s !== undefined)
    )
  ]
  cache?.candidatesByTurn.set(turn, list)
  return list
}

function chargeWorkBytes(bytes: number, cache?: AntigravityPromptMatchCache): boolean {
  const b = cache?.budget
  if (b && (b.exceeded || (b.workBytesLeft -= bytes) < 0)) {
    b.exceeded = true
    return false
  }
  return true
}

function cachedOffset<V>(
  map: Map<string, Map<number, V>> | undefined,
  text: string,
  offset: number,
  bytes: number,
  cache: AntigravityPromptMatchCache | undefined,
  compute: () => V,
  fallback: V
): V {
  let byOffset = map?.get(text)
  const hit = byOffset?.get(offset)
  if (hit !== undefined) {
    return hit
  }
  if (!chargeWorkBytes(bytes, cache)) {
    return fallback
  }
  const value = compute()
  if (map) {
    ;(byOffset ?? map.set(text, (byOffset = new Map())).get(text)!).set(offset, value)
  }
  return value
}

const LEADING_SLASH_COMMANDS = /^(?:\/\S+\s+)+(?=\S)/

/** agy records a prompt's leading slash commands as `/a /b rest`, dropping the composer's extra whitespace. */
export function agyRecordedSlashCommandPrompt(text: string): string | null {
  const rewritten = text.replace(LEADING_SLASH_COMMANDS, (lead) => lead.replace(/\s+/g, ' '))
  return rewritten === text ? null : rewritten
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
  allowSingleNewline = false,
  cache?: AntigravityPromptMatchCache
): boolean {
  if (cache?.budget && (cache.budget.exceeded || --cache.budget.comparisonsLeft < 0)) {
    cache.budget.exceeded = true
    return false
  }
  if (journalLength === 0) {
    return transcriptText.length === 0
  }
  if (transcriptText.length < journalLength) {
    return false
  }
  const offset = transcriptText.length - journalLength
  const t = transcriptText
  const hash = (o: number) =>
    cachedOffset(
      cache?.digests,
      t,
      o,
      t.length - o + 256,
      cache,
      () => digestAntigravityText(o ? t.slice(o) : t),
      ''
    )
  if (offset === 0) {
    return hash(0) === journalDigest
  }
  const hasBoundary = allowSingleNewline
    ? offset >= 1 && t[offset - 1] === '\n'
    : offset >= 2 && t.startsWith('\n\n', offset - 2)
  const c = t.charCodeAt(0)
  const ctx =
    !hasBoundary &&
    (c === 91 || c === 60 || c === 73 || c === 84) &&
    cachedOffset(
      cache?.contextPrefixes,
      t,
      offset,
      t.length + 64,
      cache,
      () => isAntigravityReconcileContextPrefix(t, offset),
      false
    )
  return (hasBoundary || ctx) && hash(offset) === journalDigest
}

/**
 * Matches an attachment-bearing prompt after peeling leading/trailing `@path` tokens emitted by
 * ACP image-ref formatting one step at a time, so the user's own `@file` mentions are preserved.
 */
export function matchesAntigravityAttachmentPromptText(
  transcriptText: string,
  journalDigest: string,
  journalLength: number,
  cache?: AntigravityPromptMatchCache
): boolean {
  const seen = new Set<string>([transcriptText])
  const queue: string[] = [transcriptText]
  while (
    queue.length > 0 &&
    seen.size <= MAX_FILE_REF_STRIP_STEPS * 2 &&
    !cache?.budget?.exceeded
  ) {
    const current = queue.shift()!
    if (matchesAntigravityPromptText(current, journalDigest, journalLength, true, cache)) {
      return true
    }
    if (!chargeWorkBytes(current.length, cache)) {
      return false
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

/** Accept both older full transcripts and the shorter prompts sent for new approvals. */
export function extractAntigravityJournalMessage(body: AgentJournalMessageItem) {
  const original = extractAntigravityMessageText(body)
  const prompt = body.role === 'user' ? workerApprovalPrompt(body) : body
  if (prompt === body) {
    return original
  }
  const { text } = extractAntigravityMessageText(prompt)
  return {
    ...original,
    approvalPrompt: { digest: digestAntigravityText(text), length: text.length }
  }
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

/** Revises pre-fix imported user steps in-place without tombstoning or rewinding later native turns. */
export async function planNormalizedAntigravityUserSteps(input: {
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
