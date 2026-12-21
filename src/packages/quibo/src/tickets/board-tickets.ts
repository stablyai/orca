import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { z } from 'zod'

export const BOARD_COLUMNS = ['queued', 'spec', 'in-progress', 'review', 'done'] as const
export type BoardColumn = (typeof BOARD_COLUMNS)[number]

export type BoardTicketSource = 'native' | 'notion'

export type BoardTicket = {
  id: string
  source: BoardTicketSource
  /** Notion page id for synced tickets. */
  externalId: string | null
  url: string | null
  title: string
  column: BoardColumn
  assignees: string[]
  priority: string | null
  updatedAt: string
}

const ticketSchema = z.object({
  id: z.string(),
  source: z.enum(['native', 'notion']),
  externalId: z.string().nullable(),
  url: z.string().nullable(),
  title: z.string(),
  column: z.enum(BOARD_COLUMNS),
  assignees: z.array(z.string()),
  priority: z.string().nullable(),
  updatedAt: z.string()
})

const storeSchema = z.object({
  version: z.literal(1),
  nextNumber: z.number().int().positive(),
  tickets: z.array(ticketSchema)
})

type StoreFile = z.infer<typeof storeSchema>

const EMPTY: StoreFile = { version: 1, nextNumber: 1, tickets: [] }

/** Tickets for users without a tracker, plus the cached copy of synced Notion tasks. */
export class BoardTicketStore {
  private state: StoreFile

  constructor(
    private readonly path: string,
    private readonly now: () => Date = () => new Date()
  ) {
    this.state = this.load()
  }

  private load(): StoreFile {
    try {
      return storeSchema.parse(JSON.parse(readFileSync(this.path, 'utf8')))
    } catch {
      return { ...EMPTY, tickets: [] }
    }
  }

  private save(): void {
    mkdirSync(dirname(this.path), { recursive: true })
    const tmp = `${this.path}.tmp`
    writeFileSync(tmp, JSON.stringify(this.state, null, 2))
    renameSync(tmp, this.path)
  }

  list(): BoardTicket[] {
    return this.state.tickets.map((ticket) => ({ ...ticket }))
  }

  createNative(input: { title: string; column?: BoardColumn }): BoardTicket {
    const title = input.title.trim()
    if (!title) {
      throw new Error('A ticket needs a title.')
    }
    const ticket: BoardTicket = {
      id: `QB-${this.state.nextNumber}`,
      source: 'native',
      externalId: null,
      url: null,
      title,
      column: input.column ?? 'queued',
      assignees: [],
      priority: null,
      updatedAt: this.now().toISOString()
    }
    this.state.nextNumber += 1
    this.state.tickets.push(ticket)
    this.save()
    return { ...ticket }
  }

  move(id: string, column: BoardColumn): BoardTicket {
    const ticket = this.state.tickets.find((entry) => entry.id === id)
    if (!ticket) {
      throw new Error(`Unknown ticket ${id}.`)
    }
    ticket.column = column
    ticket.updatedAt = this.now().toISOString()
    this.save()
    return { ...ticket }
  }

  /** Insert or update synced tickets by Notion page id; keeps ids stable across syncs. */
  upsertSynced(items: Omit<BoardTicket, 'id' | 'source'>[]): { added: number; updated: number } {
    let added = 0
    let updated = 0
    for (const item of items) {
      const existing = this.state.tickets.find(
        (entry) => entry.source === 'notion' && entry.externalId === item.externalId
      )
      if (existing) {
        Object.assign(existing, item)
        updated += 1
      } else {
        this.state.tickets.push({ ...item, id: `NT-${this.state.nextNumber}`, source: 'notion' })
        this.state.nextNumber += 1
        added += 1
      }
    }
    this.save()
    return { added, updated }
  }
}
