import { isAgentAddress } from '../bridge/agent-address'
import type { HostAgent } from '../bridge/host-contract'
import type { FactoryTicketRow, PgReader } from '../bridge/pg-reader'
import type { TicketCli } from '../bridge/ticket-cli'
import { buildWorkerList } from '../workers/worker-list'
import { scrubDeep } from '../redaction'

export type FactoryProjectSource = {
  id: string
  tickets?: Pick<TicketCli, 'list' | 'show' | 'status'>
  postgres?: () => Promise<Pick<PgReader, 'tickets' | 'messages' | 'events'>>
  workers?: () => Promise<readonly HostAgent[]>
}

export type ReadToolsOptions = {
  projects: FactoryProjectSource[]
  /** Names that mean the human in `waiting_on` and message recipients. */
  owners?: string[]
}

export type Page = { limit?: number; offset?: number }

export type Unavailable = { available: false; reason: string }

const DEFAULT_LIMIT = 50
const MAX_LIMIT = 100
// The reader's own cap; `total` cannot exceed it.
const SOURCE_LIMIT = 1000

const unavailable = (reason: string): Unavailable => ({ available: false, reason })

function paginate<T>(items: T[], { limit = DEFAULT_LIMIT, offset = 0 }: Page) {
  const size = Math.min(Math.max(Math.trunc(limit), 1), MAX_LIMIT)
  const start = Math.max(Math.trunc(offset), 0)
  const next = start + size
  return {
    available: true as const,
    items: scrubDeep(items.slice(start, next)),
    total: items.length,
    nextOffset: next < items.length ? next : null
  }
}

/** Source errors can quote stderr or connection details, so none of their text is kept. */
async function attempt<T>(read: () => Promise<T>): Promise<T | undefined> {
  try {
    return await read()
  } catch {
    return undefined
  }
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const record = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {})
const string = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value : undefined
const strings = (value: unknown): string[] =>
  (Array.isArray(value) ? value : []).flatMap(
    (entry) => string(entry) ?? string(record(entry).who) ?? []
  )

/** The body is free-form engine JSON; only these fields leave. */
function ticketBody(body: unknown) {
  const source = record(body)
  return {
    description: string(source.description),
    summary: string(source.summary),
    spec: string(source.spec),
    notes: string(source.notes),
    worker: string(source.worker) ?? string(source.assignee) ?? string(source.owner),
    humanGates: strings(source.humanGates),
    waitsOn: strings(source.waitsOn)
  }
}

const ticketSummary = (row: FactoryTicketRow) => ({
  id: row.id,
  phase: row.phase,
  title: row.title,
  flow: row.flow,
  waitingOn: ticketBody(row.body).waitsOn
})

export type NeedsOwnerItem = {
  reason: 'escalation' | 'spec' | 'blocked'
  ticket: string | null
  worker: string | null
  detail: string | null
}

const REASON_ORDER = ['escalation', 'spec', 'blocked']

export function createReadTools({ projects, owners = ['human'] }: ReadToolsOptions) {
  const byId = new Map(projects.map((project) => [project.id, project]))
  const ownerNames = new Set(owners.map((name) => name.trim().toLowerCase()))
  const isOwner = (name: unknown) =>
    typeof name === 'string' && ownerNames.has(name.trim().toLowerCase())

  async function withProject<T>(id: string, read: (project: FactoryProjectSource) => Promise<T>) {
    const project = byId.get(id)
    return project ? read(project) : unavailable('unknown project')
  }

  const database = async <T>(
    project: FactoryProjectSource,
    read: (reader: Pick<PgReader, 'tickets' | 'messages' | 'events'>) => Promise<T>
  ): Promise<T | undefined> => {
    const open = project.postgres
    return open && attempt(async () => read(await open()))
  }

  return {
    hasProject: (id: string) => byId.has(id),

    projects: () => ({
      available: true as const,
      items: scrubDeep(
        projects.map(({ id, tickets, postgres, workers }) => ({
          id,
          tools: {
            tickets_list: Boolean(tickets || postgres),
            ticket_show: Boolean(tickets || postgres),
            inbox: Boolean(postgres),
            needs_owner: Boolean(tickets || postgres || workers),
            workers: Boolean(workers),
            usage: false
          }
        }))
      )
    }),

    ticketsList: ({ project: id, ...page }: { project: string } & Page) =>
      withProject(id, async (project) => {
        const rows = await database(project, (reader) => reader.tickets(SOURCE_LIMIT))
        if (rows) {
          return paginate(rows.map(ticketSummary), page)
        }
        const listed = project.tickets && (await attempt(project.tickets.list))
        if (!listed) {
          return unavailable('no readable ticket source')
        }
        return paginate(
          listed.map((row) =>
            'unreadable' in row
              ? { id: row.ticket, unreadable: true }
              : {
                  id: row.ticket,
                  phase: row.phase,
                  title: row.title,
                  waitingOn: row.waitsOn
                }
          ),
          page
        )
      }),

    ticketShow: ({ project: id, ticket }: { project: string; ticket: string }) =>
      withProject(id, async (project) => {
        const found = await database(project, async (reader) => {
          const row = (await reader.tickets(SOURCE_LIMIT)).find((entry) => entry.id === ticket)
          return row && { row, events: await reader.events({ ticketId: row.id, limit: 20 }) }
        })
        if (found) {
          const { row, events } = found
          return scrubDeep({
            available: true as const,
            ticket: { ...ticketSummary(row), body: ticketBody(row.body) },
            events: events.map((event) => ({
              time: event.ts,
              kind: event.kind,
              command: event.cmd,
              by: event.by,
              text:
                string(event.body) ??
                string(record(event.body).text) ??
                string(record(event.body).message)
            }))
          })
        }
        const cli = project.tickets
        const state = cli && (await attempt(() => cli.show(ticket)))
        return state
          ? scrubDeep({
              available: true as const,
              ticket: { id: ticket, phase: state.phase, title: state.title },
              events: unavailable('no readable event source')
            })
          : unavailable('ticket not found or no readable ticket source')
      }),

    inbox: ({
      project: id,
      address,
      unreadOnly = false,
      ...page
    }: { project: string; address: string; unreadOnly?: boolean } & Page) =>
      withProject(id, async (project) => {
        if (!isAgentAddress(address)) {
          return unavailable('invalid address')
        }
        const rows = await database(project, (reader) =>
          reader.messages({ recipient: address, limit: SOURCE_LIMIT })
        )
        if (!rows) {
          return unavailable('no readable message source')
        }
        return paginate(
          rows
            .filter((row) => !unreadOnly || !row.read_at)
            .map((row) => ({
              id: row.id,
              from: row.sender,
              to: row.recipient,
              ticket: row.ticket,
              text: row.text,
              urgent: row.urgent,
              createdAt: row.created_at,
              readAt: row.read_at
            })),
          page
        )
      }),

    needsOwner: ({ project: id, ...page }: { project: string } & Page) =>
      withProject(id, async (project) => {
        const cli = project.tickets
        const [listed, status, rows, messages, agents] = await Promise.all([
          cli && attempt(cli.list),
          cli && attempt(cli.status),
          database(project, (reader) => reader.tickets(SOURCE_LIMIT)),
          database(project, (reader) => reader.messages({ limit: SOURCE_LIMIT })),
          project.workers && attempt(project.workers)
        ])
        const sources = {
          ticketList: listed,
          ticketStatus: status,
          tickets: rows,
          messages,
          workers: agents
        }
        const missing = Object.entries(sources).flatMap(([name, value]) => (value ? [] : name))
        if (missing.length === Object.keys(sources).length) {
          return unavailable('no readable source')
        }

        // Keyed so the same wait reported by two sources appears once.
        const items = new Map<string, NeedsOwnerItem>()
        const add = (item: NeedsOwnerItem) => {
          const key = `${item.reason}:${item.ticket ?? item.worker ?? item.detail}`
          items.set(key, items.get(key) ?? item)
        }
        const gate = (
          ticket: string,
          phase: string | null | undefined,
          gates: string[],
          waits: string[]
        ) => {
          if (phase === 'done' || (!gates.length && !waits.some(isOwner))) {
            return
          }
          const reason =
            phase === 'spec' || gates.some((name) => /spec/i.test(name)) ? 'spec' : 'blocked'
          add({ reason, ticket, worker: null, detail: gates.join(', ') || null })
        }
        for (const message of messages ?? []) {
          if (message.urgent && !message.read_at && isOwner(message.recipient)) {
            add({
              reason: 'escalation',
              ticket: message.ticket,
              worker: message.sender,
              detail: message.text
            })
          }
        }
        for (const row of listed ?? []) {
          if (!('unreadable' in row)) {
            gate(row.ticket, row.phase, row.humanGates, row.waitsOn)
          }
        }
        for (const row of rows ?? []) {
          const body = ticketBody(row.body)
          gate(row.id, row.phase, body.humanGates, body.waitsOn)
        }
        for (const row of status?.active ?? []) {
          const wait = row.waiting_on.find((entry) => isOwner(entry.who))
          if (wait) {
            add({
              reason: row.stage === 'spec' ? 'spec' : 'blocked',
              ticket: row.id,
              worker: null,
              detail: wait.why ?? null
            })
          }
        }
        for (const worker of buildWorkerList(agents ?? []).groups.waiting) {
          add({ reason: 'blocked', ticket: worker.ticketId, worker: worker.name, detail: null })
        }
        const sorted = [...items.values()].sort(
          (a, b) => REASON_ORDER.indexOf(a.reason) - REASON_ORDER.indexOf(b.reason)
        )
        return { ...paginate(sorted, page), unavailableSources: missing }
      }),

    workers: ({ project: id, ...page }: { project: string } & Page) =>
      withProject(id, async (project) => {
        const agents = project.workers && (await attempt(project.workers))
        if (!agents) {
          return unavailable('no readable worker host')
        }
        // Working directories and pane ids stay on this machine.
        const items = Object.values(buildWorkerList(agents).groups)
          .flat()
          .map(({ name, role, ticketId, status, provider, model }) => ({
            name,
            role,
            ticket: ticketId,
            status,
            provider,
            model
          }))
        return paginate(items, page)
      }),

    usage: ({ project: id }: { project: string }) =>
      withProject(id, async () => unavailable('no usage source configured'))
  }
}

export type ReadTools = ReturnType<typeof createReadTools>
