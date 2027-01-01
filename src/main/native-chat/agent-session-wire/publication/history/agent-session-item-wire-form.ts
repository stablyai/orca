import {
  dshTodoInput,
  isDshTaskItem
} from '#shared/agent-session/journal/agent-session-journal-task-list'
// Send bounded tool/diff heads with shortened markers; agentSession.item retrieves full stored content.
// Shorten other oversized content visibly while retaining row identity and full-content access.

import { normalizeToolInput } from '#shared/native-chat/tools/native-chat-tool-summary'
import { isPlainRecord } from '#shared/validation/plain-record'
import type {
  AgentJournalBoundedPayload,
  AgentJournalItemBody,
  AgentJournalRenderItem,
  AgentJournalToolCallItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import {
  boundPayload,
  boundToolInput,
  JOURNAL_RUNNING_PREVIEW_LIMITS,
  utf8Head
} from '../../../agent-session-journal/item-lifecycle/journal-payload-bounds'
import {
  HISTORY_PAGE_CONTENT_BUDGET_BYTES,
  type HistoryItemForm,
  type HistoryReader
} from './agent-session-history-page-bounds'
import { jsonBytes, shortenJsonStringsToFit } from './json-string-shortening'

export const AGENT_SESSION_WIRE_PAYLOAD_HEAD_BYTES = 16 * 1024

const CLIENT_ITEM_MAX_BYTES = HISTORY_PAGE_CONTENT_BUDGET_BYTES

function wirePayload(payload: AgentJournalBoundedPayload): AgentJournalBoundedPayload {
  // UTF-8 spends at most three bytes per UTF-16 unit, so most heads fit without encoding.
  if (
    payload.head.length * 3 <= AGENT_SESSION_WIRE_PAYLOAD_HEAD_BYTES ||
    Buffer.byteLength(payload.head, 'utf8') <= AGENT_SESSION_WIRE_PAYLOAD_HEAD_BYTES
  ) {
    return payload
  }
  return {
    ...payload,
    head: utf8Head(payload.head, AGENT_SESSION_WIRE_PAYLOAD_HEAD_BYTES),
    truncated: true
  }
}

function wireBody(body: AgentJournalItemBody): AgentJournalItemBody {
  if (body.kind === 'tool-call' && body.output) {
    const output = wirePayload(body.output)
    return output === body.output ? body : { ...body, output }
  }
  if (body.kind === 'diff') {
    const patch = wirePayload(body.patch)
    return patch === body.patch ? body : { ...body, patch }
  }
  return body
}

// Older phones only show a saved image without a read path when it is filed as output.
export function savedImagesForShortenedInput(
  body: AgentJournalToolCallItem,
  input: unknown
): Pick<AgentJournalToolCallItem, 'readImagePaths' | 'outputImagePaths'> | undefined {
  if (input === body.input || !body.readImagePaths?.length || body.outputImagePaths?.length) {
    return undefined
  }
  const args = normalizeToolInput(input)
  return isPlainRecord(args) && args.target_file === ''
    ? { readImagePaths: undefined, outputImagePaths: body.readImagePaths }
    : undefined
}

/** Shorten visibly to fit; null means the page must use an oversized-item marker. */
export function shortenedAgentJournalItem(
  item: AgentJournalRenderItem,
  maxBytes: number,
  bytes = jsonBytes(item)
): AgentJournalRenderItem | null {
  if (bytes <= maxBytes) {
    return item
  }
  if (item.body.kind === 'tool-call' && item.body.editPatch) {
    // Shorten the rest around it: a clipped row would show as the file's own text.
    const { editPatch, ...rest } = item.body
    const bare = { ...item, body: rest }
    const fitted = shortenedAgentJournalItem(bare, maxBytes - (bytes - jsonBytes(bare)))
    return fitted?.body.kind === 'tool-call'
      ? { ...fitted, body: { ...fitted.body, editPatch } }
      : null
  }
  const budget = maxBytes - (jsonBytes({ ...item, body: null, shortened: true }) - jsonBytes(null))
  const body = bodyShortenedToFit(item, budget)
  return body && { ...item, body: withoutShortenedPaths(body, item.body), shortened: true }
}

/** A to-do list keeps its shape when it can, so its labels are cut before its entries are lost. */
function bodyShortenedToFit(
  item: AgentJournalRenderItem,
  budget: number
): AgentJournalItemBody | null {
  let source = item.body
  let invalidTask = false
  // The first wire limit precedes the smaller phone limit.
  if (
    source.kind === 'tool-call' &&
    !source.taskInputShortened &&
    isDshTaskItem(item.itemId, source.name)
  ) {
    const input = dshTodoInput(source.input)
    if (input) {
      source = { ...source, input, taskInputShortened: true }
    } else {
      invalidTask = true
    }
  }
  let body = shortenJsonStringsToFit(source, budget)
  if (
    invalidTask &&
    source.kind === 'tool-call' &&
    body?.kind === 'tool-call' &&
    dshTodoInput(body.input)
  ) {
    const input = boundPayload(JSON.stringify(source.input), JOURNAL_RUNNING_PREVIEW_LIMITS)
    body = shortenJsonStringsToFit({ ...source, input }, budget)
  }
  // Fitting can shorten only the output, keeping every task label intact.
  if (
    source !== item.body &&
    source.kind === 'tool-call' &&
    body?.kind === 'tool-call' &&
    body.input === source.input
  ) {
    const { taskInputShortened: _marker, ...whole } = body
    body = whole
  }
  if (body === null && source.kind === 'tool-call') {
    body = shortenJsonStringsToFit(
      { ...source, input: boundToolInput(source.input, JOURNAL_RUNNING_PREVIEW_LIMITS) },
      budget
    )
  }
  return body
}

/** A shortened target would link to a different file. */
function withoutShortenedPaths(
  body: AgentJournalItemBody,
  original: AgentJournalItemBody
): AgentJournalItemBody {
  if (
    body.kind !== 'tool-call' ||
    original.kind !== 'tool-call' ||
    !isPlainRecord(body.input) ||
    !isPlainRecord(original.input)
  ) {
    return body
  }
  let input: Record<string, unknown> | undefined
  for (const key of [
    'file_path',
    'filePath',
    'path',
    'notebook_path',
    'target_file',
    'target_directory'
  ]) {
    if (typeof body.input[key] === 'string' && body.input[key] !== original.input[key]) {
      input ??= { ...body.input }
      // Empty paths keep nullish lookup from promoting a different field into a live image read.
      input[key] = key === 'target_directory' ? undefined : ''
      if (key !== 'target_directory' && typeof input.target_file === 'string') {
        input.target_file = ''
      }
    }
  }
  return input ? { ...body, input, ...savedImagesForShortenedInput(body, input) } : body
}

// Revision objects are immutable, so readers/subscribers may reuse wire forms.
const sentForms = new WeakMap<AgentJournalRenderItem, HistoryItemForm>()

/** A matching persisted presentation already supplies the exact current form and byte count. */
export function rememberAgentJournalItemWireForm(
  item: AgentJournalRenderItem,
  bytes: number
): HistoryItemForm {
  const form = { item, bytes }
  sentForms.set(item, form)
  return form
}

/** Keep JSON only for the caller persisting the wire form. */
export function agentJournalItemForWireWithJson(
  item: AgentJournalRenderItem,
  storedBytes?: number
): {
  form: HistoryItemForm
  json?: string
} {
  const cached = sentForms.get(item)
  if (cached) {
    return { form: cached }
  }
  const body = wireBody(item.body)
  const sent = body === item.body ? item : { ...item, body, shortened: true as const }
  if (sent === item && storedBytes !== undefined && storedBytes <= CLIENT_ITEM_MAX_BYTES) {
    return { form: rememberAgentJournalItemWireForm(item, storedBytes) }
  }
  let json = JSON.stringify(sent)
  let bytes = Buffer.byteLength(json, 'utf8')
  const fitted = shortenedAgentJournalItem(sent, CLIENT_ITEM_MAX_BYTES, bytes) ?? sent
  if (fitted !== sent) {
    json = JSON.stringify(fitted)
    bytes = Buffer.byteLength(json, 'utf8')
  }
  const form = rememberAgentJournalItemWireForm(fitted, bytes)
  sentForms.set(item, form)
  return { form, json }
}

export function agentJournalItemForWire(item: AgentJournalRenderItem): HistoryItemForm {
  return sentForms.get(item) ?? agentJournalItemForWireWithJson(item).form
}

export const CLIENT_HISTORY_READER: HistoryReader = {
  form: agentJournalItemForWire,
  budgetBytes: HISTORY_PAGE_CONTENT_BUDGET_BYTES
}
