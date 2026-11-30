// The finished run chat list: a chat's countdown per line, or a later line taking it off the list.
import { z } from 'zod'

const EntrySchema = z.object({
  sessionId: z.string().min(1),
  botId: z.string().min(1),
  /** When its countdown last started: the run's end, or the last time it was busy or active. */
  since: z.number(),
  /** Held open by something that ends on its own (a viewer, an answer, or `item`: an open item): it
   *  sets no timer until what ends the hold wakes it, besides one check per launch. */
  parked: z.union([z.literal(true), z.literal('item')]).optional(),
  /** An agent reopened it: the tab that reopen published doesn't keep it open. */
  reopened: z.literal(true).optional()
})
export type Entry = z.infer<typeof EntrySchema>
// A later line that takes a chat off the list.
const RemovedSchema = z.object({ sessionId: z.string().min(1), removed: z.literal(true) })

export type Line = Entry | z.infer<typeof RemovedSchema>

// Leading newline: a line a crash cut short never swallows the next one.
export function lineText(line: Line): string {
  return `\n${JSON.stringify(line)}`
}

// An unreadable line leaves that chat as it was, so at worst it stays open.
export function parseLine(line: string): Line | null {
  if (!line.trim()) {
    return null
  }
  try {
    const json: unknown = JSON.parse(line)
    const removed = RemovedSchema.safeParse(json)
    if (removed.success) {
      return removed.data
    }
    const entry = EntrySchema.safeParse(json)
    return entry.success ? entry.data : null
  } catch {
    return null
  }
}

// The list is rewritten once its lines (changes appended since the last rewrite) pass this many per
// tracked chat, so writes stay proportional to changes.
const COMPACT_LINES_PER_CHAT = 2
const COMPACT_MIN_LINES = 1000

export type RunChatListFile = {
  path: () => string
  read: (path: string) => Promise<string | null>
  append: (path: string, text: string) => Promise<void>
  write: (path: string, text: string) => Promise<void>
}

/** The tracked chats in memory, with each bot's parked ones, read once per profile path. */
export class RunChatList {
  private path: string | null = null
  private readonly byChat = new Map<string, Entry>()
  private readonly parkedByBot = new Map<string, Set<string>>()
  private readonly userTabs = new Set<string>()
  private lines = 0

  constructor(private readonly file: RunChatListFile) {}

  userHasTab(sessionId: string): boolean {
    return this.userTabs.has(sessionId) || this.byChat.get(sessionId)?.reopened !== true
  }

  claimUserTab(sessionId: string, enqueue: (op: () => Promise<void>) => void): void {
    if (this.userHasTab(sessionId)) {
      return
    }
    this.userTabs.add(sessionId)
    enqueue(async () => {
      const entry = (await this.load()).get(sessionId)
      if (entry?.reopened) {
        await this.save([{ ...entry, reopened: undefined }])
      }
      this.userTabs.delete(sessionId)
    })
  }

  async load(path = this.file.path()): Promise<ReadonlyMap<string, Entry>> {
    if (this.path !== path) {
      const text = await this.file.read(path)
      this.byChat.clear()
      this.parkedByBot.clear()
      this.lines = 0
      for (const line of text?.split('\n') ?? []) {
        const parsed = parseLine(line)
        if (parsed) {
          this.lines += 1
          this.apply(parsed)
        }
      }
      this.path = path
    }
    return this.byChat
  }

  /** The bot's chats held open by one of its open items. */
  heldByItemsOf(botId: string): readonly string[] {
    return [...(this.parkedByBot.get(botId) ?? [])]
  }

  /** Applies the changes in memory and on disk: appended, or rewritten once lines outgrow chats. */
  async save(changes: readonly Line[]): Promise<void> {
    if (changes.length === 0) {
      return
    }
    const path = this.file.path()
    await this.load(path)
    changes.forEach((line) => this.apply(line))
    try {
      const lines = this.lines + changes.length
      if (lines > Math.max(COMPACT_MIN_LINES, this.byChat.size * COMPACT_LINES_PER_CHAT)) {
        await this.file.write(path, [...this.byChat.values()].map(lineText).join(''))
        this.lines = this.byChat.size
      } else {
        await this.file.append(path, changes.map(lineText).join(''))
        this.lines = lines
      }
    } catch (error) {
      console.warn('[bots] could not save the finished run chat list', error)
    }
  }

  private apply(line: Line): void {
    const before = this.byChat.get(line.sessionId)
    const parked = before && this.parkedByBot.get(before.botId)
    if (parked) {
      parked.delete(line.sessionId)
      if (parked.size === 0) {
        this.parkedByBot.delete(before.botId)
      }
    }
    this.byChat.delete(line.sessionId)
    if ('removed' in line) {
      return
    }
    this.byChat.set(line.sessionId, line)
    if (line.parked === 'item') {
      const bot = this.parkedByBot.get(line.botId) ?? new Set<string>()
      bot.add(line.sessionId)
      this.parkedByBot.set(line.botId, bot)
    }
  }
}
