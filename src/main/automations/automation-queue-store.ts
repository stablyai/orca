import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { writeSecureFileAsync } from '../../shared/secure-storage/secure-file-async-write'
import { asRecord } from '../../shared/workspace-setup/setup-script-import-parsers'
import {
  AUTOMATION_QUEUE_FINISHED_WINDOW_MS,
  MAX_AUTOMATION_QUEUE_ITEMS,
  type AutomationQueueItem,
  type AutomationQueueItemInput,
  type AutomationQueueTakenItem
} from '../../shared/automations/queue/automation-queue-types'

const MAX_TAKEN_ITEMS = 100

type AutomationQueueRecord = {
  items: AutomationQueueItem[]
  taken: AutomationQueueTakenItem[]
}

function optionalText(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined
}

function parseItem(value: unknown): AutomationQueueItem | null {
  const record = asRecord(value)
  if (
    typeof record?.id !== 'string' ||
    typeof record.label !== 'string' ||
    typeof record.addedAt !== 'number'
  ) {
    return null
  }
  const title = optionalText(record.title)
  const note = optionalText(record.note)
  const repo = optionalText(record.repo)
  const worktreeId = optionalText(record.worktreeId)
  return {
    id: record.id,
    label: record.label,
    ...(title ? { title } : {}),
    ...(note ? { note } : {}),
    ...(repo ? { repo } : {}),
    ...(worktreeId ? { worktreeId } : {}),
    source: record.source === 'resume' ? 'resume' : 'todo',
    addedAt: record.addedAt
  }
}

function parseRecord(value: unknown): AutomationQueueRecord {
  const record = asRecord(value)
  const items = Array.isArray(record?.items) ? record.items : []
  const taken = Array.isArray(record?.taken) ? record.taken : []
  return {
    items: items.flatMap((entry) => parseItem(entry) ?? []),
    taken: taken.flatMap((entry) => {
      const item = parseItem(entry)
      const takenAt = asRecord(entry)?.takenAt
      return item && typeof takenAt === 'number' ? [{ ...item, takenAt }] : []
    })
  }
}

function defaultQueuesPath(): string {
  return join(getAppEnvironment().getPath('userData'), 'automation-queues.json')
}

/** Per-automation work queues on the host that owns the automations; one JSON file beside its other state. */
export class AutomationQueueStore {
  private readonly queues = new Map<string, AutomationQueueRecord>()
  private loaded: Promise<void> | null = null
  private writing: Promise<void> = Promise.resolve()

  constructor(
    private readonly path: () => string = defaultQueuesPath,
    private readonly now: () => number = Date.now
  ) {}

  async list(automationId: string): Promise<AutomationQueueItem[]> {
    await this.load()
    return [...(this.queues.get(automationId)?.items ?? [])]
  }

  /** Items `next` handed out in the last week, newest first. */
  async taken(automationId: string): Promise<AutomationQueueTakenItem[]> {
    await this.load()
    const since = this.now() - AUTOMATION_QUEUE_FINISHED_WINDOW_MS
    return (this.queues.get(automationId)?.taken ?? []).filter((item) => item.takenAt >= since)
  }

  async add(
    automationId: string,
    input: AutomationQueueItemInput,
    index?: number
  ): Promise<AutomationQueueItem> {
    await this.load()
    const queue = this.queueFor(automationId)
    if (queue.items.length >= MAX_AUTOMATION_QUEUE_ITEMS) {
      throw new Error(`The queue already holds ${MAX_AUTOMATION_QUEUE_ITEMS} items.`)
    }
    const item: AutomationQueueItem = {
      id: randomUUID(),
      label: input.label,
      ...(input.title ? { title: input.title } : {}),
      ...(input.note ? { note: input.note } : {}),
      ...(input.repo ? { repo: input.repo } : {}),
      ...(input.worktreeId ? { worktreeId: input.worktreeId } : {}),
      source: input.source ?? (input.worktreeId ? 'resume' : 'todo'),
      addedAt: this.now()
    }
    const at = Math.min(index ?? queue.items.length, queue.items.length)
    queue.items = [...queue.items.slice(0, at), item, ...queue.items.slice(at)]
    await this.persist()
    return item
  }

  async remove(automationId: string, itemId: string): Promise<boolean> {
    await this.load()
    const queue = this.queueFor(automationId)
    const next = queue.items.filter((item) => item.id !== itemId)
    if (next.length === queue.items.length) {
      return false
    }
    queue.items = next
    await this.persist()
    return true
  }

  async move(automationId: string, itemId: string, index: number): Promise<AutomationQueueItem[]> {
    await this.load()
    const queue = this.queueFor(automationId)
    const item = queue.items.find((entry) => entry.id === itemId)
    if (!item) {
      throw new Error('Queue item not found.')
    }
    const rest = queue.items.filter((entry) => entry.id !== itemId)
    const at = Math.max(0, Math.min(index, rest.length))
    queue.items = [...rest.slice(0, at), item, ...rest.slice(at)]
    await this.persist()
    return [...queue.items]
  }

  /** Pops the first item in the same synchronous step that reads it, so two callers never share one. */
  async next(automationId: string): Promise<AutomationQueueItem | null> {
    await this.load()
    const queue = this.queueFor(automationId)
    const [item, ...rest] = queue.items
    if (!item) {
      return null
    }
    queue.items = rest
    queue.taken = [{ ...item, takenAt: this.now() }, ...queue.taken].slice(0, MAX_TAKEN_ITEMS)
    await this.persist()
    return item
  }

  async forget(automationId: string): Promise<void> {
    await this.load()
    if (this.queues.delete(automationId)) {
      await this.persist()
    }
  }

  private queueFor(automationId: string): AutomationQueueRecord {
    let queue = this.queues.get(automationId)
    if (!queue) {
      queue = { items: [], taken: [] }
      this.queues.set(automationId, queue)
    }
    return queue
  }

  private load(): Promise<void> {
    this.loaded ??= readFile(this.path(), 'utf8')
      .then((contents) => {
        const queues = asRecord(asRecord(JSON.parse(contents))?.queues) ?? {}
        for (const [automationId, value] of Object.entries(queues)) {
          if (!this.queues.has(automationId)) {
            this.queues.set(automationId, parseRecord(value))
          }
        }
      })
      .catch(() => undefined)
    return this.loaded
  }

  /** Awaited by every mutation so a returned change is already on disk; writes are chained
   *  because two in-flight renames could otherwise publish out of order. */
  private persist(): Promise<void> {
    const snapshot = JSON.stringify(
      {
        version: 1,
        queues: Object.fromEntries(
          [...this.queues].filter(([, queue]) => queue.items.length > 0 || queue.taken.length > 0)
        )
      },
      null,
      2
    )
    this.writing = this.writing
      .catch(() => undefined)
      .then(async () => {
        await writeSecureFileAsync(this.path(), snapshot)
      })
    return this.writing
  }
}

let shared: AutomationQueueStore | null = null

export function getAutomationQueueStore(): AutomationQueueStore {
  shared ??= new AutomationQueueStore()
  return shared
}
