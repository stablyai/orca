import type { AiVaultSessionPreviewMessage } from '#shared/ai-vault/contracts/ai-vault-types'
import type SyncDatabase from '../../../sqlite/sync-database'
import { timestampIso } from '../../parsing/session-scanner-accumulator'
import { parseJsonObject } from '../../parsing/session-json-object'
import { asRecord } from '../../parsing/session-record-fields'
import { decodeSessionMessage } from '../../transcripts/session-decoded-message'
import type { HermesConversation } from './hermes-state-db-conversations'
import { SQL_TOOL_ERROR } from './hermes-tool-error'
import type { HermesSchema } from './hermes-state-db-schema'

// Hermes marks JSON-encoded (multimodal) content with this prefix (hermes_state.py _CONTENT_JSON_PREFIX).
const CONTENT_JSON_PREFIX = '\u0000json:'
// Previews and titles need only the start of a message; a pasted log can be megabytes.
const PREVIEW_CONTENT_BYTES = 16 * 1024
// Compare bytes: SQLite text functions stop at the prefix's leading NUL, so a text comparison never matches.
const MULTIMODAL = `substr(CAST(m.content AS BLOB), 1, 6) = x'006a736f6e3a'`
const PARTS = 'CAST(substr(CAST(m.content AS BLOB), 7) AS TEXT)'
// Inline images are base64 no reader shows: each becomes a bare image part inside SQLite, so a
// screenshot-heavy conversation never carries them into JS.
const MULTIMODAL_CONTENT = `char(0) || 'json:' || (SELECT json_group_array(CASE WHEN p.type = 'object' AND json_extract(p.value, '$.type') = 'image_url' THEN json_object('type', 'image_url') ELSE p.value END) FROM json_each(${PARTS}) p)`
// Rows whose parts don't parse are read as plain text, so a cut preview of one still shows nothing.
const MULTIMODAL_ARRAY = `CASE WHEN ${MULTIMODAL} AND json_valid(${PARTS}) THEN json_type(${PARTS}) = 'array' ELSE 0 END`

/** What the display projection needs of a row: no bodies, so a long store costs no payload memory. */
export type MessageIdentity = {
  id: number
  role: string
  timestamp: number
  active: number
  compacted: number
  display_order: number | null
  message_uid: string | null
  tool_call_id: string | null
  session_id: string
  /** A correction whose content repeats the turn's prompt; only its sidecar has these words. */
  sidecar_steer: string | null
}

/** One logical displayed row after compaction-generation folding, carrying stable and folded IDs. */
type DisplayedMessageIdentity = MessageIdentity & {
  /** Earliest row identity folded into this display slot, stable across compaction carries. */
  stableId?: string
  /** Other distinct `${session_id}:${id}` identities folded into this display slot. */
  aliasIds?: readonly string[]
}

export type MessageRow = {
  id: number
  session_id: string
  role: string
  content: string | null
  content_truncated: number
  steer_text: string | null
  typed_ask: string | null
  compressed_summary: number
  tool_calls: string | null
  tool_call_id: string | null
  tool_error: number
  reasoning: string | null
  timestamp: number
}

// Hermes may put the real message on either side of its model-only handoff.
// Respect the stored flag and paragraph boundaries. A prompt can quote these markers.
const SUMMARY_END =
  '\n\n--- END OF CONTEXT SUMMARY — respond to the message below, not the summary above ---'
const PRIOR_START = '[PRIOR CONTEXT — for reference only; not a new message]\n'
const PRIOR_END = '\n\n[END OF PRIOR CONTEXT — COMPACTION SUMMARY BELOW]\n\n[CONTEXT '
export const REPLAY =
  '[STILL IN PROGRESS — this is the active request, restated after the compaction boundary because it was not finished yet. Continue it; do not start over.]\n'
const CONTINUE =
  'Continue from the compressed conversation context above. This marker exists because no human user turn was available.'

// Extract the live text inside SQLite. Even a short request can come after a
// summary longer than the preview or native transcript's entire text budget.
function summaryText(source: string): string {
  return `CASE
    WHEN instr(${source}, '[CONTEXT ') = 1 AND instr(${source}, '${SUMMARY_END}') > 0
      THEN ltrim(substr(${source}, instr(${source}, '${SUMMARY_END}') + ${SUMMARY_END.length}), char(10))
    WHEN instr(${source}, '${PRIOR_START}') = 1 AND instr(${source}, '${PRIOR_END}') > 0
      THEN substr(${source}, ${PRIOR_START.length + 1}, instr(${source}, '${PRIOR_END}') - ${PRIOR_START.length + 1})
    ELSE ${source} END`
}

const SUMMARY_TEXT = summaryText('m.content')

/** Plain text without the handoff Hermes flagged in the row. Cut it only after this. */
export function visibleTextSql(schema: HermesSchema): string {
  return schema.messages.has('_compressed_summary')
    ? `CASE WHEN m._compressed_summary = 1 THEN ${SUMMARY_TEXT} ELSE m.content END`
    : 'm.content'
}

function visibleSummaryClause(schema: HermesSchema): string {
  if (!schema.messages.has('_compressed_summary')) {
    return ''
  }
  // Count only visible turns, but retain calls even if the summary was their only text.
  const noCalls = schema.messages.has('tool_calls') ? 'AND m.tool_calls IS NULL' : ''
  return `AND CASE WHEN m._compressed_summary = 1 ${noCalls} THEN (${SUMMARY_TEXT}) <> '' ELSE 1 END`
}

function modelOnlyClause(schema: HermesSchema): string {
  return schema.messages.has('display_metadata')
    ? `AND (m.display_metadata IS NULL OR instr(m.display_metadata, 'model_only') = 0 OR COALESCE(json_extract(CASE WHEN json_valid(m.display_metadata) THEN m.display_metadata ELSE '{}' END, '$.model_only'), 0) = 0)`
    : ''
}

/** Every user, assistant and tool row of the segments in order, rewound ones included: a rewound
 *  newest copy hides the message (model-only rows never paint). */
export function readMessageIdentities(
  db: SyncDatabase,
  schema: HermesSchema,
  conversation: HermesConversation
): MessageIdentity[] {
  const has = (column: string) => schema.messages.has(column)
  const statement =
    db.prepare(`SELECT m.id, m.session_id, m.role, m.timestamp, ${has('active') ? 'm.active' : '1 AS active'},
      ${has('compacted') ? 'm.compacted' : '0 AS compacted'},
      ${has('display_order') ? 'm.display_order' : 'NULL AS display_order'},
      ${has('message_uid') ? 'm.message_uid' : 'NULL AS message_uid'},
      ${has('tool_call_id') ? 'm.tool_call_id' : 'NULL AS tool_call_id'},
      ${steerColumn(schema, `CASE WHEN ${steerContentWords(schema)} IS NULL THEN ${steerSidecarWords(schema)} END`)} AS sidecar_steer
    FROM messages m
    WHERE m.session_id = ? AND m.role IN ('user', 'assistant', 'tool') ${modelOnlyClause(schema)}
      ${visibleSummaryClause(schema)}
    ORDER BY m.id`)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the query projects every MessageIdentity column.
  return conversation.segments.flatMap((segment) => statement.all(segment.id) as MessageIdentity[])
}

function shownCopy(current: MessageIdentity | null, next: MessageIdentity): MessageIdentity {
  if (!current) {
    return next
  }
  // A shortened copy can leave the full result archived or live in a parent session.
  if (
    current.role === 'tool' &&
    next.role === 'tool' &&
    current.message_uid &&
    current.message_uid === next.message_uid &&
    (current.compacted === 1 || current.timestamp === next.timestamp) &&
    (next.display_order ?? 0) > (current.display_order ?? 0)
  ) {
    return current
  }
  return next.active >= current.active ? next : current
}

/** Hermes' display projection (hermes_state_messages.py `_dedupe_display_generations`): one message
 *  per display slot or message_uid, painted as its live copy, and hidden when its newest copy was
 *  rewound, so a rewind in a compression continuation never brings back the parent's copy. */
export function displayedMessages(
  identities: readonly MessageIdentity[]
): DisplayedMessageIdentity[] {
  const groups: {
    first: MessageIdentity
    shown: MessageIdentity | null
    newestRemoved: boolean
    foldedIds?: Set<string>
  }[] = []
  const groupOf = new Map<string, number>()
  for (const row of identities) {
    const removed = row.active === 0 && row.compacted === 0
    // A sidecar-only correction shares the prompt's slot and timestamp; its words tell them apart.
    const slot =
      row.sidecar_steer !== null
        ? `steer:${row.timestamp}:${row.sidecar_steer}`
        : row.display_order !== null
          ? `slot:${row.session_id}:${row.display_order}`
          : null
    const keys = [
      ...(slot !== null ? [slot] : []),
      ...(row.message_uid ? [`uid:${row.message_uid}`] : [])
    ]
    // Stores from before display identities: a carried copy keeps its role, timestamp and call id.
    if (keys.length === 0) {
      keys.push(`copy:${row.role}:${row.timestamp}:${row.tool_call_id ?? ''}`)
    }
    let index = keys.map((key) => groupOf.get(key)).find((found) => found !== undefined)
    if (index === undefined) {
      index = groups.length
      groups.push({ first: row, shown: null, newestRemoved: false })
    }
    keys.forEach((key) => groupOf.set(key, index))
    const group = groups[index]
    if (row.id !== group.first.id || row.session_id !== group.first.session_id) {
      ;(group.foldedIds ??= new Set()).add(`${row.session_id}:${row.id}`)
    }
    group.newestRemoved = removed
    if (!removed) {
      group.shown = shownCopy(group.shown, row)
    }
  }
  return groups.flatMap((group) => {
    if (!group.shown || group.newestRemoved) {
      return []
    }
    const stableId = `${group.first.session_id}:${group.first.id}`
    const aliasIds = group.foldedIds?.size ? [...group.foldedIds] : undefined
    const idChanged =
      group.first.id !== group.shown.id || group.first.session_id !== group.shown.session_id
    return [
      !idChanged && !aliasIds
        ? group.shown
        : {
            ...group.shown,
            ...(idChanged ? { stableId } : {}),
            ...(aliasIds ? { aliasIds } : {})
          }
    ]
  })
}

// A Hermes steer is a mid-turn user correction wrapped in instructions for the model.
// Older stores can put the original prompt in content and the correction only in
// api_content. Never select that sidecar verbatim. Extract before clipping long rows.
function steerWords(schema: HermesSchema, source: string): string {
  // A compaction summary can quote an earlier correction, so drop it before looking for the marker.
  // MATERIALIZED: SQLite would otherwise repeat this scan of the whole row for every use of value.
  const candidate = schema.messages.has('_compressed_summary')
    ? `SELECT CASE WHEN m._compressed_summary = 1 THEN ${summaryText('raw')} ELSE raw END AS value FROM (SELECT ${source} AS raw)`
    : `SELECT ${source} AS value`
  return `(WITH candidate AS MATERIALIZED (${candidate}), frame AS (
      SELECT substr(value, instr(value, '[OUT-OF-BAND USER MESSAGE')) AS body
      FROM candidate WHERE instr(value, '[OUT-OF-BAND USER MESSAGE') > 0
    ), bounds AS (
      SELECT body, instr(body, char(10)) AS opening, instr(body, '[/OUT-OF-BAND USER MESSAGE]') AS closing
      FROM frame
    )
    SELECT nullif(trim(substr(body, opening + 1, closing - opening - 1), char(9, 10, 13, 32)), '')
    FROM bounds WHERE closing > opening AND opening > 0
      AND substr(rtrim(substr(body, 1, opening - 1), char(13)), -1) = ']')`
}

function steerContentWords(schema: HermesSchema): string {
  return steerWords(
    schema,
    `CASE WHEN ${MULTIMODAL_ARRAY} THEN (
    SELECT group_concat(CASE
      WHEN p.type = 'text' THEN p.value
      WHEN p.type = 'object' THEN CASE
        WHEN coalesce(json_extract(p.value, '$.type'), 'text') IN ('text', 'input_text', 'output_text')
        THEN json_extract(p.value, '$.text') END
      END, char(10)) FROM json_each(${PARTS}) p
  ) ELSE m.content END`
  )
}

function steerSidecarWords(schema: HermesSchema): string {
  return schema.messages.has('api_content') ? steerWords(schema, 'm.api_content') : 'NULL'
}

function steerColumn(schema: HermesSchema, words: string): string {
  return schema.messages.has('display_kind')
    ? `CASE WHEN m.role = 'user' AND m.display_kind = 'steer' THEN ${words} END`
    : 'NULL'
}

function bodyColumns(
  schema: HermesSchema,
  options: { full: boolean; tools: boolean; textChars?: number }
): string {
  const { full, tools, textChars } = options
  const has = (column: string) => schema.messages.has(column)
  const reasoning = ['reasoning_content', 'reasoning'].filter(has).map((column) => `m.${column}`)
  const reasoningColumn =
    reasoning.length > 1 ? `COALESCE(${reasoning.join(', ')})` : (reasoning[0] ?? 'NULL')
  const text = visibleTextSql(schema)
  const limited = (source: string) =>
    !full
      ? `CAST(substr(CAST(${source} AS BLOB), 1, ${PREVIEW_CONTENT_BYTES}) AS TEXT)`
      : textChars
        ? `substr(${source}, 1, ${textChars})`
        : source
  // Only select the original prompt. An image-only turn has an empty string,
  // which SQLite's byte-limited substr on an empty blob turns into NULL.
  // Multimodal text is matched uncut, so its prompt must be too.
  const typedAsk = "json_extract(m.display_metadata, '$.typed_ask')"
  const ask = has('display_metadata')
    ? `CASE WHEN m.role = 'user' AND json_valid(m.display_metadata)
        THEN CASE WHEN json_type(m.display_metadata, '$.typed_ask') = 'text'
          THEN coalesce(CASE WHEN ${MULTIMODAL_ARRAY} THEN ${typedAsk} ELSE ${limited(typedAsk)} END, '') END END`
    : 'NULL'
  return [
    'm.id',
    'm.session_id',
    'm.role',
    'm.timestamp',
    `${ask} AS typed_ask`,
    has('_compressed_summary')
      ? 'm._compressed_summary AS compressed_summary'
      : '0 AS compressed_summary',
    // Multimodal content is JSON whose text a cut would lose; only plain text is cut.
    `CASE WHEN ${MULTIMODAL_ARRAY} THEN ${MULTIMODAL_CONTENT} ELSE ${limited(text)} END AS content`,
    `${limited(steerColumn(schema, `coalesce(${steerContentWords(schema)}, ${steerSidecarWords(schema)})`))} AS steer_text`,
    full
      ? '0 AS content_truncated'
      : `NOT (${MULTIMODAL_ARRAY}) AND length(CAST(${text} AS BLOB)) > ${PREVIEW_CONTENT_BYTES} AS content_truncated`,
    tools && has('tool_calls') ? 'm.tool_calls' : 'NULL AS tool_calls',
    // Only the chat transcript, which cuts texts, shows failures; the scanner skips the parse.
    `${textChars ? SQL_TOOL_ERROR : '0'} AS tool_error`,
    tools && has('tool_call_id') ? 'm.tool_call_id' : 'NULL AS tool_call_id',
    `${textChars && reasoning.length > 0 ? `substr(${reasoningColumn}, 1, ${textChars})` : reasoningColumn} AS reasoning`
  ].join(', ')
}

const SKILL_HEADER =
  /^\[IMPORTANT: The user has invoked the "([^"\n]+)" skill, indicating they want you to follow its instructions\. The full skill content is loaded below\.\]\n\n/
const SKILL_FOOTER =
  ']\nResolve any relative paths in this skill (e.g. `scripts/foo.js`, `templates/config.yaml`) against that directory, then run them with the terminal tool using the absolute path.'
// Only the exact blocks Hermes writes after the manual: it can also join a later prompt to this row.
const SKILL_CONFIG_BLOCK =
  /\n\n\[Skill config \(from [^\n]+[/\\]config\.yaml\):\n(?: {2}[^\n=]+ = [^\n]*\n)+\]/
const SKILL_SETUP_NOTE_BLOCK =
  /\n\n\[Skill setup note: (?:Required environment setup was skipped\. Continue loading the skill and explain any reduced functionality if it matters\.|Secure secret entry is not (?:supported over messaging|available)\. Load this skill in the local CLI to be prompted, or add the key to [^\n]+[/\\]\.env manually\.|Setup needed before using this skill: missing [^\n]+)\]/
const SKILL_SUPPORTING_FILES_BLOCK =
  /\n\n\[This skill has supporting files(?: \(paths relative to the skill directory above\))?:\]\n(?:- [^\n]+\n)+\nLoad any of these with skill_view\(name="[^"\n]+", file_path="<path>"\), or run scripts directly by absolute path \(e\.g\. `node [^\n]+[/\\]scripts\/foo\.js`\)\./
const SKILL_INSTRUCTION_BLOCK =
  /\n\nThe user has provided the following instruction alongside the skill invocation: (?<instruction>[^]*?)/
const SKILL_RUNTIME_NOTE_BLOCK =
  /\n\n\[Runtime note: Save the markdown plan with write_file to this exact relative path inside the active workspace\/backend cwd: \.hermes[/\\]plans[/\\][^\n]+\.md\]/
const SKILL_TAIL = new RegExp(
  `^(?:${SKILL_CONFIG_BLOCK.source})?(?:${SKILL_SETUP_NOTE_BLOCK.source})?(?:${SKILL_SUPPORTING_FILES_BLOCK.source})?(?:${SKILL_INSTRUCTION_BLOCK.source})?(?:${SKILL_RUNTIME_NOTE_BLOCK.source})?$`
)

// Hermes sends `/skill ask` as the whole manual with the ask last, past where a long row is cut.
function readSkillCommand(db: SyncDatabase, row: MessageRow, name: string): string | null {
  const tail = db
    .prepare(
      `WITH turn AS MATERIALIZED (
         SELECT ${row.compressed_summary ? SUMMARY_TEXT : 'm.content'} AS value FROM messages m WHERE m.id = ?
       ) SELECT substr(value, nullif(instr(value, ?), 0) + ?, ?) AS tail FROM turn`
    )
    .get(row.id, SKILL_FOOTER, SKILL_FOOTER.length, row.content?.length ?? 0)?.tail
  const match = typeof tail === 'string' && SKILL_TAIL.exec(tail)
  return match ? `/${name} ${match.groups?.instruction ?? ''}`.trimEnd() : row.content
}

const BODY_BATCH = 200

/** Bodies of the chosen rows, in their order, a batch at a time so a capture never holds them all.
 *  `full: false` reads only each message's opening bytes; `textChars` cuts plain text and reasoning. */
export function* readMessageBodies(
  db: SyncDatabase,
  schema: HermesSchema,
  rows: readonly MessageIdentity[],
  options: { full: boolean; tools: boolean; textChars?: number }
): Generator<MessageRow> {
  for (let start = 0; start < rows.length; start += BODY_BATCH) {
    const batch = rows.slice(start, start + BODY_BATCH)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bodyColumns projects every MessageRow column.
    const found = db
      .prepare(
        `SELECT ${bodyColumns(schema, options)} FROM messages m
         WHERE m.id IN (${batch.map(() => '?').join(',')})`
      )
      .all(...batch.map((row) => row.id)) as MessageRow[]
    const byId = new Map(found.map((row) => [row.id, row]))
    for (const row of batch) {
      const body = byId.get(row.id)
      if (body?.role === 'user') {
        const steer = body.steer_text?.trim()
        if (steer) {
          // A user can quote a replay or continuation marker in the correction itself.
          body.content = steer
          body.typed_ask = null
          yield body
          continue
        }
        if (body.content === CONTINUE) {
          continue
        }
        if (body.content?.startsWith(REPLAY)) {
          body.content = body.content.slice(REPLAY.length)
        } else if (body.content?.startsWith(`${CONTINUE}\n`)) {
          body.content = body.content.slice(CONTINUE.length).replace(/^\n+/, '')
        }
        const skill = body.typed_ask === null && SKILL_HEADER.exec(body.content ?? '')
        if (skill) {
          body.content = readSkillCommand(db, body, skill[1])
        }
      }
      if (body) {
        yield body
      }
    }
  }
}

// For a multipart request Hermes inserts whole text parts around the existing
// text and images. Do not treat a quoted marker inside a part as a boundary.
function displayedParts(row: MessageRow, parts: unknown[]): unknown[] {
  if (row.compressed_summary) {
    const first = asRecord(parts[0])?.text
    if (
      typeof first === 'string' &&
      first.startsWith('[CONTEXT ') &&
      first.endsWith(`${SUMMARY_END}\n\n`)
    ) {
      parts = parts.slice(1)
    } else if (first === PRIOR_START) {
      // Hermes can restate the request in a part of its own after the summary.
      const summary = parts.findLastIndex((part) => {
        const text = asRecord(part)?.text
        return typeof text === 'string' && text.startsWith(PRIOR_END) && text.endsWith(SUMMARY_END)
      })
      parts = summary > 0 ? parts.slice(1, summary) : parts
    }
  }
  return row.role === 'user' ? withoutReplayHeader(parts) : parts
}

function withoutReplayHeader(parts: unknown[]): unknown[] {
  const index = parts.findIndex((part) => {
    const text = asRecord(part)?.text
    return typeof text === 'string' && text.trim() !== ''
  })
  const part = asRecord(parts[index])
  const text = typeof part?.text === 'string' ? part.text.trimStart() : ''
  if (!text.startsWith(REPLAY)) {
    return parts
  }
  const request = text.slice(REPLAY.length)
  return parts.toSpliced(index, 1, ...(request ? [{ ...part, text: request }] : []))
}

// Hermes stamps the user's text before appending notes to an image turn.
// Flattened rows interleave screenshot markers with the lines of the prompt.
// A submit-time row may differ entirely from the stamp, which wins in that case.
function imagePrompt(content: string, ask: string): string {
  if (!content.includes('[screenshot')) {
    return ask
  }
  const image = /^\[screenshot(?: detail=(?:low|high|auto))?\]$/
  const lines = content.split('\n')
  let end = 0
  for (const line of ask ? ask.split('\n') : []) {
    while (end < lines.length && lines[end] !== line && image.test(lines[end])) {
      end++
    }
    if (lines[end++] !== line) {
      return ask
    }
  }
  while (end < lines.length && image.test(lines[end])) {
    end++
  }
  return lines.slice(0, end).join('\n')
}

// In raw parts, keep images through the end of the prompt, even on an image-only turn.
function imagePromptParts(parts: unknown[], ask: string): unknown {
  let matched = 0
  let end = 0
  for (const part of parts) {
    const record = asRecord(part)
    if (record?.type === 'image_url') {
      end++
      continue
    }
    if (matched === ask.length) {
      break
    }
    const text = typeof part === 'string' ? part : record?.text
    if (typeof text !== 'string') {
      return ask
    }
    if (text) {
      const chunk = matched === 0 ? text : `\n${text}`
      if (!ask.startsWith(chunk, matched)) {
        return ask
      }
      matched += chunk.length
    }
    end++
  }
  return matched === ask.length ? parts.slice(0, end) : ask
}

export function decodedContent(row: MessageRow): unknown {
  const { content, typed_ask: ask } = row
  if (!content?.startsWith(CONTENT_JSON_PREFIX)) {
    if (ask === null || !content) {
      return ask ?? content
    }
    // A flattened compaction carrier adds a newline before the first original part.
    // An audio-only turn has an empty stamp and no image, so keep its stored text.
    return (
      imagePrompt(row.compressed_summary ? content.replace(/^\n/, '') : content, ask) || content
    )
  }
  try {
    const parts: unknown = JSON.parse(content.slice(CONTENT_JSON_PREFIX.length))
    if (!Array.isArray(parts)) {
      return ask ?? parts
    }
    const shown = displayedParts(row, parts)
    return ask === null ? shown : imagePromptParts(shown, ask)
  } catch {
    // A cut multimodal preview is not JSON any more; it has no text to show.
    return ask ?? (row.content_truncated ? null : content)
  }
}

function toolCallBlocks(toolCalls: string | null): unknown[] {
  if (!toolCalls) {
    return []
  }
  let calls: unknown
  try {
    calls = JSON.parse(toolCalls)
  } catch {
    return []
  }
  if (!Array.isArray(calls)) {
    return []
  }
  return calls.flatMap((call) => {
    const fn = asRecord(asRecord(call)?.function)
    if (!fn) {
      return []
    }
    const input = typeof fn.arguments === 'string' ? parseJsonObject(fn.arguments) : null
    return [{ type: 'tool_use', name: fn.name, input: input ?? fn.arguments }]
  })
}

function messageRole(role: string): AiVaultSessionPreviewMessage['role'] {
  return role === 'user' || role === 'assistant' || role === 'tool' || role === 'system'
    ? role
    : 'unknown'
}

export function decodeHermesMessage(row: MessageRow, includeTools: boolean) {
  const content = decodedContent(row)
  const role = messageRole(row.role)
  if (role === 'tool') {
    return decodeSessionMessage(
      'tool',
      [{ type: 'tool_result', content }],
      timestampIso(row.timestamp),
      { includeTools }
    )
  }
  const blocks: unknown[] = []
  if (row.reasoning && role === 'assistant') {
    blocks.push({ type: 'reasoning', text: row.reasoning })
  }
  blocks.push(...(Array.isArray(content) ? content : content ? [content] : []))
  blocks.push(...toolCallBlocks(row.tool_calls))
  return decodeSessionMessage(role, blocks, timestampIso(row.timestamp), { includeTools })
}
