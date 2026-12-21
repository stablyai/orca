import { createHash } from 'node:crypto'
import type { AgentJournalCursor } from '../../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionHistoryResult } from '../../../../../shared/agent-session/agent-session-wire'

const SCHEMA = 'orca-visible-dialogue/v1'
const MAX_BYTES = 4 * 1024 * 1024
const MAX_ITEMS = 50_000
type Row = [number, number, string, 'user' | 'assistant' | null, string | null]
type Reader = {
  cursor(): Promise<AgentJournalCursor>
  page(before?: AgentJournalCursor): Promise<AgentSessionHistoryResult>
  item(id: string): Promise<AgentJournalRenderItem | null | undefined>
}

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function refused(): never {
  throw new Error(
    'Full dialogue snapshot unavailable: source boundary or complete payload could not be verified.'
  )
}

function safeId(value: string): boolean {
  return /^[a-z0-9_-]{1,128}$/i.test(value)
}

function sameCursor(a: AgentJournalCursor, b: AgentJournalCursor): boolean {
  return a.epoch === b.epoch && a.sequence === b.sequence
}

function redactedText(item: AgentJournalRenderItem): string {
  if (item.body.kind !== 'message') {
    return ''
  }
  return item.body.blocks
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('')
    .toWellFormed()
    .replace(
      /-----BEGIN [^\n]*PRIVATE KEY-----[\s\S]*?-----END [^\n]*PRIVATE KEY-----/g,
      '[REDACTED]'
    )
    .replace(
      /\b(?:authorization|api[_ -]?key|token|password|secret|cookie)\s*[:=][^\r\n]*/gi,
      '[REDACTED]'
    )
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, '[REDACTED]')
    .replace(/\b(?:gh[pousr]_|github_pat_|sk-|xox[baprs]-)[A-Za-z0-9_-]{8,}/g, '[REDACTED]')
    .replace(/\b[^\s@]+@[^\s@]+\.[a-z]{2,}\b/gi, '[REDACTED]')
    .replace(/(?:\+82[- .]?)?\b01[016789][- .]?\d{3,4}[- .]?\d{4}\b/g, '[REDACTED]')
    .replace(/\b\d{6}-[1-8]\d{6}\b/g, '[REDACTED]')
    .replace(/\0/g, '')
}

function isVisible(item: AgentJournalRenderItem): boolean {
  return (
    !item.agentId &&
    item.producerKind !== 'background' &&
    item.body.kind === 'message' &&
    (item.body.role === 'user' || item.body.role === 'assistant')
  )
}

/** Walk the authoritative visible journal of one exact conversation, refusing a changed boundary. */
export async function captureVisibleDialogue(sessionId: string, reader: Reader) {
  const boundary = await reader.cursor()
  if (
    !safeId(sessionId) ||
    !safeId(boundary.epoch) ||
    !Number.isSafeInteger(boundary.sequence) ||
    boundary.sequence < 1
  ) {
    refused()
  }
  const rows: Row[] = []
  const seen = new Set<string>()
  let before: AgentJournalCursor | undefined
  let size = 0
  for (;;) {
    const result = await reader.page(before)
    const page = result.page
    if (
      !result.ok ||
      page.sessionId !== sessionId ||
      page.epoch !== boundary.epoch ||
      (page.liveCursor && !sameCursor(page.liveCursor, boundary))
    ) {
      refused()
    }
    for (const item of page.items) {
      if (
        seen.has(item.itemId) ||
        !Number.isSafeInteger(item.sequence) ||
        item.sequence < 1 ||
        item.sequence > boundary.sequence ||
        (before && item.sequence >= before.sequence) ||
        rows.length >= MAX_ITEMS
      ) {
        refused()
      }
      seen.add(item.itemId)
      let full = item
      if (item.shortened && isVisible(item)) {
        const recovered = await reader.item(item.itemId)
        if (
          !recovered ||
          recovered.shortened ||
          recovered.itemId !== item.itemId ||
          recovered.revision !== item.revision ||
          recovered.sequence !== item.sequence ||
          recovered.sequenceIndex !== item.sequenceIndex ||
          !isVisible(recovered)
        ) {
          refused()
        }
        full = recovered
      }
      const text = isVisible(full) ? redactedText(full) : ''
      const role =
        text.trim() &&
        full.body.kind === 'message' &&
        (full.body.role === 'user' || full.body.role === 'assistant')
          ? full.body.role
          : null
      const row: Row = [
        item.sequence,
        item.sequenceIndex ?? 0,
        digest(item.itemId),
        role,
        role ? text : null
      ]
      rows.push(row)
      size += Buffer.byteLength(JSON.stringify(row)) + 1
      if (size > MAX_BYTES) {
        refused()
      }
    }
    if (!page.hasOlder) {
      break
    }
    const next = page.window.nextCursor
    if (
      !page.items.length ||
      next.epoch !== boundary.epoch ||
      next.sequence < 1 ||
      next.sequence !== Math.min(...page.items.map((item) => item.sequence)) ||
      next.sequence > boundary.sequence ||
      (before && next.sequence >= before.sequence)
    ) {
      refused()
    }
    before = next
  }
  if (!sameCursor(await reader.cursor(), boundary)) {
    refused()
  }
  rows.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  if (
    rows.some(
      (row, i) =>
        !Number.isSafeInteger(row[1]) ||
        row[1] < 0 ||
        (i > 0 && rows[i - 1][0] === row[0] && rows[i - 1][1] === row[1])
    )
  ) {
    refused()
  }
  const visible = rows.filter((row) => row[3] !== null)
  if (!visible.length) {
    refused()
  }
  const binding = [SCHEMA, sessionId, boundary.epoch, boundary.sequence]
  return {
    schema: SCHEMA,
    source: { session_id: sessionId, epoch: boundary.epoch, cursor: boundary.sequence },
    manifest: {
      complete: true as const,
      source_count: rows.length,
      visible_count: visible.length,
      source_sha256: digest([binding, rows.map((row) => row.slice(0, 4))]),
      visible_sha256: digest([binding, visible])
    },
    rows
  }
}
