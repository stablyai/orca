// Text normalization, SHA-256 prompt matching (with ride-along paragraph tolerance), and message text extraction.

import { createHash } from 'node:crypto'
import type { AgentJournalItemBody } from '../../shared/agent-session/journal/agent-session-journal-types'
import { isAntigravityOrcaContextPrefix } from '../../shared/agent-session/view/messages/antigravity-orca-context-prefix'

const FILE_REF_TOKEN = /^@(?:"(?:\\"|[^"])*"|'[^']*'|\S+)/
const TRAILING_FILE_REF_TOKEN = /(?:^|\s)@(?:"(?:\\"|[^"])*"|'[^']*'|\S+)$/
const MAX_FILE_REF_STRIP_STEPS = 8

export function normalizeAntigravityText(text: string): string {
  return text.replace(/\r\n?/g, '\n').trim()
}

export function digestAntigravityText(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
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
  if (!hasBoundary && !isAntigravityOrcaContextPrefix(transcriptText, offset)) {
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

export function extractAntigravityMessageText(body: AgentJournalItemBody): {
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
      if (block.text.length > 0) {
        texts.push(block.text)
      }
    } else {
      hasNonText = true
    }
  }
  return { text: normalizeAntigravityText(texts.join('\n')), hasNonText }
}
