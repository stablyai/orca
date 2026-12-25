// Settled Dispatches' worker reads, kept between chat-tree refreshes so a refresh re-reads only running
// workers and Dispatches whose rows changed since. A write to any of a Dispatch's rows drops its read.
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { OrchestrationSessionWorker } from '../../../shared/orchestration-session-workers'
import type { DispatchRowChange } from '../../runtime/orchestration/db/worker-status-notice'

const SETTLED_STATES = new Set<OrchestrationSessionWorker['state']>([
  'completed',
  'failed',
  'stopped'
])

/** Per bot, so one bot's many chats never evict another's. */
export const BOT_CHAT_TREE_WORKER_CACHE_MAX = 4096
/** Global cap across all bots so many bots cannot pin unbounded cloned worker summaries. */
export const BOT_CHAT_TREE_WORKER_CACHE_GLOBAL_MAX = 8192

type CachedWorker = { worker: OrchestrationSessionWorker; evidence: string }

export type BotChatTreeWorkerRead = {
  botId: string
  dispatchIds: readonly string[]
  /** The Dispatches whose rows say they ended; only those are kept, once their read agrees. */
  settled: ReadonlySet<string>
  /** The live status a worker's read took its agent and host from; a kept read whose status since
   *  changed (a host reconnected, an agent exited) is read again. */
  evidenceOf: (worker: OrchestrationSessionWorker) => string
  /** The database the reads came from; another one drops every read. */
  source: unknown
}

export class BotChatTreeWorkerCache {
  private readonly byBot = new Map<string, Map<string, CachedWorker>>()
  private readonly byDispatch = new Map<string, Set<Map<string, CachedWorker>>>()
  /** Bumped by every drop; a read only stores what nothing dropped while it ran. */
  private epoch = 0
  private clearedAt = 0
  private readonly droppedAt = new Map<string, number>()
  private readonly botReadSeq = new Map<string, number>()
  private readSeq = 0
  private source: unknown = null
  private totalEntries = 0
  private readonly globalMax: number

  constructor(
    private readonly max = BOT_CHAT_TREE_WORKER_CACHE_MAX,
    globalMax = BOT_CHAT_TREE_WORKER_CACHE_GLOBAL_MAX
  ) {
    this.globalMax = Math.max(max, globalMax)
  }

  async read(
    request: BotChatTreeWorkerRead,
    readFresh: (dispatchIds: readonly string[]) => Promise<OrchestrationSessionWorker[]>
  ): Promise<OrchestrationSessionWorker[]> {
    const { settled, evidenceOf } = request
    if (request.source !== this.source) {
      this.source = request.source
      this.drop(null)
    }
    let workers = this.byBot.get(request.botId)
    if (!workers) {
      workers = new Map()
    } else {
      this.byBot.delete(request.botId)
    }
    // Keep most-recently-used bots last so idle bots are identifiable during global eviction.
    this.byBot.set(request.botId, workers)
    this.botReadSeq.set(request.botId, ++this.readSeq)
    const kept: OrchestrationSessionWorker[] = []
    const missing: string[] = []
    for (const id of request.dispatchIds) {
      const cached = settled.has(id) ? workers.get(id) : undefined
      if (cached && evidenceOf(cached.worker) === cached.evidence) {
        // Most recently used last, so the oldest falls out first.
        workers.delete(id)
        workers.set(id, cached)
        kept.push(cached.worker)
      } else {
        missing.push(id)
      }
    }
    if (missing.length === 0) {
      return kept
    }
    const started = this.epoch
    const fresh = await readFresh(missing)
    if (this.clearedAt <= started && this.byBot.get(request.botId) === workers) {
      this.byBot.delete(request.botId)
      this.byBot.set(request.botId, workers)
      for (const worker of fresh) {
        const id = worker.dispatchId
        if (
          settled.has(id) &&
          SETTLED_STATES.has(worker.state) &&
          (this.droppedAt.get(id) ?? 0) <= started
        ) {
          // A copy: a clipped summary's slice would otherwise keep its whole report alive while cached.
          const had = workers.has(id)
          workers.delete(id)
          workers.set(id, { worker: structuredClone(worker), evidence: evidenceOf(worker) })
          if (!had) {
            this.totalEntries += 1
          }
          let owners = this.byDispatch.get(id)
          if (!owners) {
            owners = new Set()
            this.byDispatch.set(id, owners)
          }
          owners.add(workers)
        }
      }
      for (const id of workers.keys()) {
        if (workers.size <= this.max) {
          break
        }
        this.remove(workers, id)
      }
      this.evictGlobal(request.botId)
    }
    return [...kept, ...fresh]
  }

  /** Forgets the reads of bots no longer on the host. */
  keepBots(botIds: readonly string[]): void {
    const live = new Set(botIds)
    for (const [botId, workers] of this.byBot) {
      if (!live.has(botId)) {
        for (const id of workers.keys()) {
          this.remove(workers, id)
        }
        this.byBot.delete(botId)
        this.botReadSeq.delete(botId)
      }
    }
  }

  /** The database's notice of a Dispatch row write; one to a row no Dispatch owns changes no read. */
  rowChanged(dispatchId: string | null, change: DispatchRowChange): void {
    if (dispatchId !== null || change === 'deleted') {
      this.drop(dispatchId)
    }
  }

  /** These Dispatches' rows changed; null drops every read (a reset). */
  drop(dispatchId: string | readonly string[] | null): void {
    if (dispatchId !== null && typeof dispatchId !== 'string') {
      for (const id of dispatchId) {
        this.drop(id)
      }
      return
    }
    this.epoch += 1
    if (dispatchId === null) {
      this.byBot.clear()
      this.byDispatch.clear()
      this.droppedAt.clear()
      this.botReadSeq.clear()
      this.totalEntries = 0
      this.clearedAt = this.epoch
      return
    }
    for (const workers of this.byDispatch.get(dispatchId) ?? []) {
      if (workers.delete(dispatchId)) {
        this.totalEntries -= 1
      }
    }
    this.byDispatch.delete(dispatchId)
    this.droppedAt.set(dispatchId, this.epoch)
    if (this.droppedAt.size > this.max) {
      // Older drops only guard reads that started before them; forgetting them all is as safe as a reset.
      this.droppedAt.clear()
      this.clearedAt = this.epoch
    }
  }
  private evictGlobal(activeBotId: string): void {
    if (this.totalEntries <= this.globalMax) {
      return
    }
    const botCount = this.byBot.size
    const idleCutoff = this.readSeq - botCount * 2
    // Pass 1: reclaim genuinely idle bots first before touching any bot in the active rotation.
    for (const [botId, botWorkers] of this.byBot) {
      if (this.totalEntries <= this.globalMax) {
        return
      }
      if (botId === activeBotId || (this.botReadSeq.get(botId) ?? 0) > idleCutoff) {
        continue
      }
      for (const id of botWorkers.keys()) {
        if (this.totalEntries <= this.globalMax) {
          break
        }
        this.remove(botWorkers, id)
      }
      if (botWorkers.size === 0) {
        this.byBot.delete(botId)
        this.botReadSeq.delete(botId)
      }
    }
    if (this.totalEntries <= this.globalMax) {
      return
    }
    // Pass 2: trim bots above their fair share (largest first) to prevent sequential-scan LRU thrashing.
    const fairShare = Math.max(1, Math.floor(this.globalMax / Math.max(1, this.byBot.size)))
    const bySizeDesc = [...this.byBot.entries()].sort((a, b) => b[1].size - a[1].size)
    for (const [botId, botWorkers] of bySizeDesc) {
      if (this.totalEntries <= this.globalMax) {
        return
      }
      for (const id of botWorkers.keys()) {
        if (botWorkers.size <= fairShare || this.totalEntries <= this.globalMax) {
          break
        }
        this.remove(botWorkers, id)
      }
      if (botWorkers.size === 0 && botId !== activeBotId) {
        this.byBot.delete(botId)
        this.botReadSeq.delete(botId)
      }
    }
    // Pass 3: fallback oldest-bot eviction if total still exceeds globalMax after fair-share trim.
    for (const [botId, botWorkers] of this.byBot) {
      if (this.totalEntries <= this.globalMax) {
        break
      }
      for (const id of botWorkers.keys()) {
        if (this.totalEntries <= this.globalMax) {
          break
        }
        this.remove(botWorkers, id)
      }
      if (botWorkers.size === 0 && botId !== activeBotId) {
        this.byBot.delete(botId)
        this.botReadSeq.delete(botId)
      }
    }
  }
  private remove(workers: Map<string, CachedWorker>, id: string): void {
    if (workers.delete(id)) {
      this.totalEntries -= 1
    }
    const owners = this.byDispatch.get(id)
    if (owners?.delete(workers) && owners.size === 0) {
      this.byDispatch.delete(id)
    }
  }
}

/** The status row a worker's agent and host are read from, as a key that changes when that row does. */
export function workerStatusEvidence(
  rows: readonly AgentStatusIpcPayload[]
): (worker: OrchestrationSessionWorker) => string {
  const byPane = new Map<string, AgentStatusIpcPayload>()
  const byHandle = new Map<string, AgentStatusIpcPayload>()
  for (const row of rows) {
    byPane.set(row.paneKey, row)
    if (row.terminalHandle) {
      byHandle.set(row.terminalHandle, row)
    }
  }
  const key = (row: AgentStatusIpcPayload | undefined): string =>
    row ? `${row.agentType ?? ''}|${row.connectionId ?? ''}` : ''
  // A worker's row is matched by its pane, else by its terminal handle.
  return (worker) =>
    `${key(worker.paneKey ? byPane.get(worker.paneKey) : undefined)}/${key(
      worker.address ? byHandle.get(worker.address) : undefined
    )}`
}
