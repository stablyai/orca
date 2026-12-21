import type { AgentJournalCursor } from '../../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionHistoryResult } from '../../../../../shared/agent-session/agent-session-wire'

import {
  dialogueDigest as digest,
  hasDialogueText,
  type PiDialogueSourceProof
} from '../../../../pi/rpc/history/rpc-dialogue-source-proof'

const SCHEMA = 'orca-visible-dialogue/v2'
const MAX_BYTES = 4 * 1024 * 1024
const MAX_ITEMS = 50_000
type Exclusion =
  | 'subagent'
  | 'background'
  | 'non_message'
  | 'tool'
  | 'system'
  | 'reasoning'
  | 'no_text'
type Row = [
  number,
  number,
  string,
  'user' | 'assistant' | null,
  string | null,
  Exclusion | null,
  boolean
]
const EXCLUSIONS: Exclusion[] = [
  'subagent',
  'background',
  'non_message',
  'tool',
  'system',
  'reasoning',
  'no_text'
]
type Reader = {
  cursor(): Promise<AgentJournalCursor>
  page(before?: AgentJournalCursor): Promise<AgentSessionHistoryResult>
  item(id: string): Promise<AgentJournalRenderItem | null | undefined>
  sourceProof(cursor: AgentJournalCursor): Promise<PiDialogueSourceProof>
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

function redactedText(words: string): string {
  if (!words.isWellFormed()) {
    refused()
  }
  return words
    .replace(
      /-----BEGIN [^\n]*PRIVATE KEY-----[\s\S]*?-----END [^\n]*PRIVATE KEY-----/g,
      '[REDACTED]'
    )
    .replace(
      /\b(?:authorization|api[_ -]?key|token|password|secret|cookie)\s*[:=][^\r\n]*/gi,
      '[REDACTED]'
    )
    .replace(/hv[sb]\.[A-Za-z0-9._-]{16,}/g, '[REDACTED]')
    .replace(/\b(?:sk|pk)-[A-Za-z0-9._-]{20,}/g, '[REDACTED]')
    .replace(
      /\b(?:plane_api_[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16}\b|glpat-[A-Za-z0-9_-]{16,})/g,
      '[REDACTED]'
    )
    .replace(
      new RegExp(
        String.raw`(?<![A-Za-z0-9])(?:[A-Za-z0-9]+[_.-])*(?:token|secret|password|passwd|pat|api[_.-]?key|unseal[_.-]?key)(?:[_.-][A-Za-z0-9]+)*"?[\s\p{White_Space}]*[:=][^\r\n]*`,
        'giu'
      ),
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

function exclusion(item: AgentJournalRenderItem): Exclusion {
  if (item.agentId) {
    return 'subagent'
  }
  if (item.producerKind === 'background') {
    return 'background'
  }
  if (item.body.kind !== 'message') {
    return 'non_message'
  }
  switch (item.body.role) {
    case 'tool':
    case 'system':
    case 'reasoning':
      return item.body.role
    default:
      return 'no_text'
  }
}

/** Walk one exact journal and compare all original visible text locally with the native file. */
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
  const proof = await reader.sourceProof(boundary)
  const rows: Row[] = []
  const visibleProof = new Map<string, string>()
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
      const words =
        isVisible(full) && full.body.kind === 'message'
          ? full.body.blocks
              .flatMap((block) => (block.type === 'text' ? [block.text] : []))
              .join('')
          : ''
      const role =
        hasDialogueText(words) &&
        full.body.kind === 'message' &&
        (full.body.role === 'user' || full.body.role === 'assistant')
          ? full.body.role
          : null
      const rowId = digest(item.itemId)
      if (role) {
        visibleProof.set(rowId, digest([role, words]))
      }
      const text = role ? redactedText(words) : null
      const row: Row = [
        item.sequence,
        item.sequenceIndex ?? 0,
        rowId,
        role,
        text,
        role ? null : exclusion(full),
        text !== null && text !== words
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
  const finalProof = await reader.sourceProof(boundary)
  if (
    !visible.length ||
    visible.some((row) => !row[4] || !hasDialogueText(row[4])) ||
    !sameCursor(await reader.cursor(), boundary) ||
    proof.stability !== finalProof.stability ||
    proof.provider_binding_sha256 !== finalProof.provider_binding_sha256 ||
    visible.length !== proof.visible.length ||
    visible.some((row, i) => visibleProof.get(row[2]) !== proof.visible[i])
  ) {
    refused()
  }
  const capturedAt = new Date().toISOString()
  const source = { session_id: sessionId, epoch: boundary.epoch, cursor: boundary.sequence }
  const origin = {
    method: 'orca-pi-linear-history/v1',
    provider_binding_sha256: proof.provider_binding_sha256,
    native_entry_count: proof.native_entry_count,
    coverage: 'present-linear-visible',
    historical_deletions: 'unknown',
    non_visible_journal_integrity: 'not_verified',
    native_excluded_blocks: proof.native_excluded_blocks
  }
  const binding = [
    SCHEMA,
    sessionId,
    boundary.epoch,
    boundary.sequence,
    capturedAt,
    origin.method,
    origin.provider_binding_sha256,
    origin.native_entry_count,
    origin.coverage,
    origin.historical_deletions,
    origin.non_visible_journal_integrity,
    [
      origin.native_excluded_blocks.image,
      origin.native_excluded_blocks.thinking,
      origin.native_excluded_blocks.toolCall
    ]
  ]
  const excluded = Object.fromEntries(
    EXCLUSIONS.map((reason) => [reason, rows.filter((row) => row[5] === reason).length])
  )
  return {
    schema: SCHEMA,
    source,
    origin,
    manifest: {
      complete: true as const, // Complete only for origin.coverage.
      captured_at: capturedAt,
      last_visible: visible.at(-1)?.slice(0, 3),
      source_count: rows.length,
      visible_count: visible.length,
      excluded,
      redacted_visible_count: visible.filter((row) => row[6]).length,
      source_sha256: digest([binding, rows.map((row) => [...row.slice(0, 4), row[5], row[6]])]),
      visible_sha256: digest([binding, visible])
    },
    rows
  }
}
