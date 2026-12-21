import { PgReaderError } from './quibo-core.mjs'
import { MissingDsnError, openReader } from './reader.mjs'
import { isEngineError } from './engine.mjs'
import { sampleMode } from './sample-mode.mjs'
import { isRecord, pipelineState, pullRequest, text } from './ticket-card.mjs'

// Matches the board's window, so every card it shows can be opened.
const TICKET_LIMIT = 500
const EVENT_LIMIT = 200
// Keeps a full timeline under the panel's tree size limit.
const EVENT_TEXT_LIMIT = 500
const SPEC_LIMIT = 8000
const PR_LIMIT = 20
const RUN_LIMIT = 50
const LABEL_LIMIT = 200

const uniqueByLink = (prs) => [...new Map(prs.map((pr) => [pr.href ?? pr.label, pr])).values()]
const clip = (value, limit) => (value.length > limit ? `${value.slice(0, limit)}…` : value)
// The runner's branch per ticket, as engine-session.mjs names it.
const RUN_BRANCH = /^(?:refs\/heads\/)?(quibo\/ticket-\d+-[\w-]{1,32})$/

function specSummary(body) {
  const spec = isRecord(body.spec) ? body.spec.summary : body.spec
  return text(spec) || text(body.summary) || text(body.description)
}

function toPr(entry) {
  const pr = pullRequest(entry)
  if (!pr) {
    return null
  }
  const state = isRecord(entry) ? text(entry.status) || text(entry.state) : ''
  const merged = isRecord(entry) && entry.merged === true
  return { ...pr, status: clip(state || (merged ? 'merged' : ''), LABEL_LIMIT) }
}

function eventText(body) {
  if (!isRecord(body)) {
    return text(body)
  }
  return text(body.text) || text(body.message) || text(body.summary) || text(body.note)
}

const eventAt = (row) => Date.parse(row.ts ?? '') || Date.parse(row.inserted_at) || 0

// A claim is one agent run on one machine; its release ends the run.
function runsFromRows(rows) {
  const runs = []
  let open = null
  for (const row of [...rows].sort((a, b) => eventAt(a) - eventAt(b) || a.id - b.id)) {
    const body = isRecord(row.body) ? row.body : {}
    if (row.kind === 'claim.claimed') {
      open = {
        claimNumber: Number.isInteger(body.claimNumber) ? body.claimNumber : null,
        machine: clip(text(body.machineId), LABEL_LIMIT),
        startedAt: eventAt(row),
        endedAt: null
      }
      runs.push(open)
    } else if (row.kind === 'claim.released' && open) {
      open.endedAt = eventAt(row)
      open = null
    }
  }
  return runs.slice(-RUN_LIMIT)
}

function toEvent(row) {
  return {
    id: row.id,
    at: eventAt(row),
    kind: clip(text(row.kind), LABEL_LIMIT),
    cmd: clip(text(row.cmd), LABEL_LIMIT),
    by: clip(text(row.by), LABEL_LIMIT),
    text: clip(eventText(row.body), EVENT_TEXT_LIMIT)
  }
}

const label = (value) =>
  typeof value === 'string' || typeof value === 'number' ? clip(String(value), LABEL_LIMIT) : ''

/** The newest lost-claim conflict event, when the engine still holds the ticket for a person. */
export function syncConflict(body, rows) {
  if (body.syncConflict !== true) {
    return null
  }
  // Readers differ in row order, so the newest is picked by time.
  const row = rows
    .filter((each) => each.kind === 'ticket.conflict' && isRecord(each.body) && each.body.claimLost === true)
    .sort((a, b) => eventAt(b) - eventAt(a) || b.id - a.id)[0]
  const data = isRecord(row?.body) ? row.body : {}
  return {
    claimNumber: Number.isInteger(data.claimNumber) ? data.claimNumber : null,
    kept: label(data.kept),
    rejected: label(data.rejected),
    at: row ? eventAt(row) : 0
  }
}

/** The run branch from the ticket body, else from its newest event that names one. */
export function branchName(body, rows) {
  const sources = [body, ...rows.map((row) => (isRecord(row.body) ? row.body : null))]
  for (const source of sources) {
    const match = RUN_BRANCH.exec(text(source?.branch))
    if (match) {
      return match[1]
    }
  }
  return ''
}

function toDetail(row, rows) {
  const body = isRecord(row.body) ? row.body : {}
  const prs = Array.isArray(body.prs) ? body.prs : []
  return {
    id: row.id,
    title: row.title ?? '',
    phase: row.phase ?? '',
    workflow: text(row.flow),
    worker: text(body.worker) || text(body.assignee) || text(body.owner),
    reason: clip(text(body.reason), LABEL_LIMIT),
    spec: clip(specSummary(body), SPEC_LIMIT),
    prs: uniqueByLink(prs.map(toPr).filter(Boolean)).slice(0, PR_LIMIT),
    pipeline: pipelineState(body, prs),
    runs: runsFromRows(rows.slice(0, EVENT_LIMIT)),
    branch: branchName(body, rows.slice(0, EVENT_LIMIT)),
    events: rows
      .slice(0, EVENT_LIMIT)
      .map(toEvent)
      .sort((a, b) => a.at - b.at || a.id - b.id),
    truncated: rows.length > EVENT_LIMIT,
    conflict: syncConflict(body, rows.slice(0, EVENT_LIMIT))
  }
}

/** @param {import('orca/worker').OrcaWorker} orca */
export function registerDetail(orca, openTickets = openReader) {
  orca.panels.handle('ticket', async (input) => {
    const id = text(input?.id)
    const envFile = String((await orca.settings.get('envFile')) ?? '').trim()
    const sample = await sampleMode(orca)
    try {
      const reader = await openTickets(envFile, sample)
      try {
        const row = (await reader.tickets(TICKET_LIMIT)).find((ticket) => ticket.id === id)
        if (!row) {
          return { ticket: null, error: 'Ticket not found' }
        }
        // Newest first, one extra to tell whether older ones exist.
        const events = await reader.events({ ticketId: row.id, limit: EVENT_LIMIT + 1 })
        return { ticket: toDetail(row, events), error: null, sample }
      } finally {
        await reader.close()
      }
    } catch (error) {
      // Other errors may quote the connection string.
      const safe =
        error instanceof PgReaderError || error instanceof MissingDsnError || isEngineError(error)
      const message = safe ? error.message : 'Cannot connect to the factory database'
      return { ticket: null, error: message }
    }
  })
}
