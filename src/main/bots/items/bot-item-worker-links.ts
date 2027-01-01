// Workers started for an item (`worker-start --item`), linked from orchestration's own record on each
// Dispatch change, as a write of the bot chat that started it: that chat shows the link and the move
// to In progress as its own item note. A crash between a Dispatch's commit and its link loses that
// link; the worker still reports to its chat. A follow-up stays on the link of the Dispatch it
// continues; a linked worker's change makes its item re-read. A change no item links reads one
// Dispatch row and calls no bots DB worker.
import { ReverseIndexedMap } from '#shared/collections/reverse-indexed-map'
import { DispatchWriteSequenceTracker } from './bot-items-linked-worker-prints'
import type { WorkerRead } from './bot-items-link-join-deadline'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { workerStartOptions } from '../../runtime/orchestration/workers/launch/worker-launch-observation'
import { dispatchItemUid, lineageAncestors } from './bot-item-dispatch-facts'
import type { BotItemLinkView } from '#shared/bots/items/bot-items'
import { noteBotItemWrite } from './bot-item-chat-notes'
import type { BotItemsRemote } from './bot-items-ops'
import type { TrackedBotItems } from './bot-item-dispatch-link-refs'
import type { BotItemRecord } from './bot-items-schema'

export type BotItemWorkerLinksDeps = {
  /** The active profile's store, only when its items file is open. */
  store: () => TrackedBotItems | null
  db: () => OrchestrationDb
  /** The chat that started a Dispatch: its live session and its chat id; null when unknown. */
  starter: (dispatchId: string) => { sessionId: string; chatId: string } | null
  /** The agent whose chat started a Dispatch, live or not; null when unknown. */
  starterBotId: (dispatchId: string) => string | null
  /** An item's links as the wire shows them, which name a write's new links. */
  linksOf: (item: BotItemRecord) => Promise<readonly BotItemLinkView[] | undefined>
  sendOwedMail: () => Promise<void>
  /** Keeps how these linked workers ended, each read at a Dispatch on its chain. */
  keepEnded: (
    store: BotItemsRemote,
    workers: readonly { ref: string; dispatchId: string }[]
  ) => Promise<void>
  /** These items changed; their bots' panels re-read. */
  changed: (store: BotItemsRemote, uids: readonly string[], itemWritten: boolean) => Promise<void>
  warn: (error: unknown) => void
}

export class BotItemWorkerLinks {
  private changedDispatches = new Set<string>()
  private queued = false

  constructor(private readonly deps: BotItemWorkerLinksDeps) {}

  dispatchChanged(dispatchId: string): void {
    this.changedDispatches.add(dispatchId)
    if (!this.queued) {
      this.queued = true
      queueMicrotask(() => void this.flush().catch(this.deps.warn))
    }
  }

  private async flush(): Promise<void> {
    this.queued = false
    const ids = [...this.changedDispatches]
    this.changedDispatches = new Set()
    const store = this.deps.store()
    if (!store) {
      return
    }
    const db = this.deps.db()
    const lineages = new Map<string, string[]>()
    const lineageOf = (id: string): string[] => {
      let lineage = lineages.get(id)
      if (!lineage) {
        lineage = lineageAncestors(db, id)
        lineages.set(id, lineage)
      }
      return lineage
    }
    const touched: string[] = []
    for (const id of ids) {
      const uid = dispatchItemUid(db, id)
      if (uid && (await this.link(store.remote, uid, id, lineageOf(id)))) {
        touched.push(uid)
      }
    }
    const linkedRefs = await store.linkedDispatches()
    const refs =
      linkedRefs.size === 0
        ? []
        : [...new Set(ids.flatMap(lineageOf))].filter((ref) => linkedRefs.has(ref))
    const linked = refs.length > 0 ? await store.remote.linksTo('dispatch', refs) : []
    await this.deps.changed(
      store.remote,
      [...touched, ...linked.map((link) => link.itemUid)],
      touched.length > 0
    )
    // By linked Dispatch, as a chain changed at two steps is one worker; its read finds the newest.
    const changed = new Map(
      ids.flatMap((id) =>
        lineageOf(id).flatMap((ref) => (linkedRefs.has(ref) ? [[ref, id] as const] : []))
      )
    )
    await this.deps.keepEnded(
      store.remote,
      [...changed].map(([ref, dispatchId]) => ({ ref, dispatchId }))
    )
  }

  private async link(
    store: BotItemsRemote,
    uid: string,
    dispatchId: string,
    lineage: readonly string[]
  ): Promise<boolean> {
    const links = await store.links(uid)
    const linked = links.find((entry) => entry.kind === 'dispatch' && lineage.includes(entry.ref))
    let resumeWait: number | undefined
    if (linked) {
      // A turn can confirm readiness after the start receipt has already gone out.
      const worker =
        lineage.length > 1 && this.deps.db().workerDispatches.getWorkerDispatch(dispatchId)
      const wait =
        worker && worker.state === 'ready' && workerStartOptions(worker.start_options).itemWaitEvent
      if (typeof wait !== 'number' || (await store.get(uid))?.waitEvent !== wait) {
        return false
      }
      resumeWait = wait
    }
    const starter = this.deps.starter(dispatchId)
    const eventId = await store.linkStartedWorker(uid, linked?.ref ?? dispatchId, {
      resumeWait,
      botId: this.deps.starterBotId(dispatchId),
      chatId: starter?.chatId ?? null
    })
    if (eventId === null) {
      return false
    }
    const item = starter ? await store.get(uid) : null
    if (item && starter) {
      const links = await this.deps.linksOf(item)
      await noteBotItemWrite(store, starter.sessionId, item, eventId, links)
      await this.deps.sendOwedMail()
    }
    return true
  }
}

// Keep the original refs for each active terminal dispatch or chat lineage.
export class LinkedWorkerPhases {
  private readonly bindings = new ReverseIndexedMap<string, string, string>(
    (key) => [key],
    Object.is
  )
  private readonly edges = new DispatchWriteSequenceTracker()
  private readonly changes = new DispatchWriteSequenceTracker()

  begin() {
    const edge = this.edges.current()
    const change = this.changes.current()
    return (
      reads: Map<string, WorkerRead>,
      invalid: (ref: string, latest?: string) => boolean
    ): boolean => {
      let retry = false
      const updates = new Map<string, string | undefined>()
      // Validate the whole batch before recording changes in the bounded history.
      for (const [ref, row] of reads) {
        const worker = row.worker
        const key = worker?.phaseKey
        const inconclusive =
          !key && (worker?.state === 'unverifiable' || worker?.state === 'working')
        const changed = key !== this.bindings.get(ref)
        if (
          invalid(ref, worker?.dispatchId) ||
          (changed && this.changes.hasWriteSince([ref], change))
        ) {
          reads.delete(ref)
          retry = true
        } else if (key && this.edges.hasWriteSince([key], edge)) {
          this.suppressIdle(reads, ref)
          retry = true
        } else if (changed && !inconclusive) {
          updates.set(ref, key)
        }
      }
      this.install(reads, updates)
      return retry
    }
  }

  private install(reads: Map<string, WorkerRead>, updates: Map<string, string | undefined>): void {
    for (const [ref, key] of updates) {
      if (key && !this.bindings.has(ref) && this.bindings.size >= 8192) {
        this.suppressIdle(reads, ref)
        continue
      }
      if (key) {
        this.bindings.set(ref, key)
      } else {
        this.bindings.delete(ref)
      }
      this.changes.record(ref)
    }
  }

  private suppressIdle(reads: Map<string, WorkerRead>, ref: string): void {
    const row = reads.get(ref)
    if (row?.worker?.turnEnded) {
      reads.set(ref, { ...row, worker: { ...row.worker, turnEnded: false } })
    }
  }

  // A turn edge changes the projection only. Resolve current owners without running a write.
  notifier(
    openedStore: () => BotItemsRemote | null,
    notify: (botIds: string[]) => void
  ): (key: string, coveredBot: string | null, broadcast: boolean) => void {
    let pending = new Map<string, string | null>()
    async function flush(): Promise<void> {
      const covered = pending
      pending = new Map()
      const store = openedStore()
      if (!store) {
        return
      }
      const links = await store.linksTo('dispatch', [...covered.keys()])
      const uids = [...new Set(links.map((link) => link.itemUid))]
      if (!uids.length) {
        return
      }
      const { items } = await store.ownerStatusTargets(uids)
      const owners = new Map(items.map((item) => [item.uid, item.ownerBotId]))
      const recipients = new Set<string>()
      for (const { itemUid, ref } of links) {
        const owner = owners.get(itemUid)
        if (owner && owner !== covered.get(ref)) {
          recipients.add(owner)
        }
      }
      if (recipients.size && store === openedStore()) {
        notify([...recipients])
      }
    }
    return (key, coveredBot, broadcast) => {
      this.edges.record(key)
      if (broadcast) {
        return
      }
      const refs = this.bindings.keysFor(key)
      if (refs.size && !pending.size) {
        queueMicrotask(
          () => void flush().catch((error) => console.warn('[bots] worker phase', error))
        )
      }
      for (const ref of refs) {
        const prior = pending.get(ref)
        pending.set(ref, prior === undefined || prior === coveredBot ? coveredBot : null)
      }
    }
  }
}
