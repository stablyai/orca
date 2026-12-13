// Send bounded tool/diff heads with shortened markers; agentSession.item retrieves full stored content.
// Shorten other oversized content visibly while retaining row identity and full-content access.

import type {
  AgentJournalBoundedPayload,
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  boundToolInput,
  JOURNAL_RUNNING_PREVIEW_LIMITS,
  utf8Head
} from '../../../agent-session-journal/item-lifecycle/journal-payload-bounds'
import {
  HISTORY_PAGE_CONTENT_BUDGET_BYTES,
  type HistoryItemForm,
  type HistoryReader
} from './agent-session-history-page-bounds'
import { isJsonPayload } from '../../../../../shared/agent-session/view/messages/mail-payload-display-text'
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

function classifyMailBeforeShortening(body: AgentJournalItemBody): AgentJournalItemBody {
  if (body.kind !== 'message' || body.from?.orchestration?.message !== 'mail-notice') {
    return body
  }
  const notice = body.from.orchestration
  const text = body.blocks.find((block) => block.type === 'text')?.text
  if (!text) {
    return body
  }
  const messages = notice.messages.map((member) => {
    const content = member.content
    if (!content?.payload || content.payloadIsJson !== undefined) {
      return member
    }
    const [start, end] = content.payload
    if (start < 0 || end <= start || end > text.length) {
      return member
    }
    return {
      ...member,
      content: { ...content, payloadIsJson: isJsonPayload(text.slice(start, end)) }
    }
  })
  return { ...body, from: { ...body.from, orchestration: { ...notice, messages } } }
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
  const budget = maxBytes - (jsonBytes({ ...item, body: null, shortened: true }) - jsonBytes(null))
  let body = shortenJsonStringsToFit(classifyMailBeforeShortening(item.body), budget)
  if (body === null && item.body.kind === 'tool-call') {
    body = shortenJsonStringsToFit(
      { ...item.body, input: boundToolInput(item.body.input, JOURNAL_RUNNING_PREVIEW_LIMITS) },
      budget
    )
  }
  return body === null ? null : { ...item, body, shortened: true }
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
export function agentJournalItemForWireWithJson(item: AgentJournalRenderItem): {
  form: HistoryItemForm
  json?: string
} {
  const cached = sentForms.get(item)
  if (cached) {
    return { form: cached }
  }
  const body = wireBody(item.body)
  const sent = body === item.body ? item : { ...item, body, shortened: true as const }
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
