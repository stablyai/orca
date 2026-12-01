import type { Bot } from '../../shared/bot-types'
import type { BotChangeScope } from '../../shared/bots/bot-change-scope'
import type { BotDispatchPlacement } from './bot-chat-dispatches'
import type { BotChatTreeEntry } from './bot-chat-tree-entry'

const NO_OWNERS: ReadonlySet<string> = new Set()

export class BotDispatchOwners {
  private readonly byDispatch = new Map<string, Set<string>>()
  private catalogSize: number | undefined
  private discovered = false
  private pending = new Set<string>()

  constructor(
    private readonly discover: () => boolean,
    private readonly deps: {
      records: () => object | null
      changed: (scope: BotChangeScope) => void
    }
  ) {}

  add(botId: string, dispatchId: string): void {
    let owners = this.byDispatch.get(dispatchId)
    if (!owners) {
      owners = new Set()
      this.byDispatch.set(dispatchId, owners)
    }
    owners.add(botId)
  }

  replace(botId: string, entries: Map<string, BotChatTreeEntry>, entry: BotChatTreeEntry): void {
    const next = entry.build.placement
    const previous = entries.get(botId)?.build.placement
    if (previous) {
      this.forget(botId, previous, next)
    }
    for (const id of next.dispatchIds()) {
      this.add(botId, id)
    }
    entries.set(botId, entry)
  }

  private forget(botId: string, previous: BotDispatchPlacement, next?: BotDispatchPlacement): void {
    for (const id of previous.dispatchIds()) {
      if (!next?.has(id)) {
        const owners = this.byDispatch.get(id)
        if (owners?.delete(botId) && owners.size === 0) {
          this.byDispatch.delete(id)
        }
      }
    }
  }

  prune(
    entries: Map<string, BotChatTreeEntry>,
    bots: readonly Bot[],
    forgetChecks: (id: string) => void
  ): void {
    const ids = new Set(bots.map((bot) => bot.id))
    this.catalogSize = ids.size
    for (const [id, entry] of entries) {
      if (!ids.has(id)) {
        this.forget(id, entry.build.placement)
        entries.delete(id)
        forgetChecks(id)
      }
    }
  }

  progress(dispatchId: string, readBots: number, followingRecords: boolean): void {
    const owners = this.byDispatch.get(dispatchId)
    if (owners) {
      this.notice(owners)
    } else if (
      !this.discovered &&
      !(readBots === this.catalogSize && followingRecords) &&
      this.deps.records()
    ) {
      // Discover unread bots once, after the write, then reuse the index for later notes.
      if (this.pending.size === 0) {
        queueMicrotask(() => this.discoverPending())
      }
      this.pending.add(dispatchId)
    }
  }

  private discoverPending(): void {
    const pending = this.pending
    if (pending.size === 0) {
      return
    }
    this.pending = new Set()
    this.discovered = this.discover()
    if (!this.discovered) {
      return
    }
    const owners = new Set<string>()
    for (const id of pending) {
      for (const botId of this.byDispatch.get(id) ?? NO_OWNERS) {
        owners.add(botId)
      }
    }
    this.notice(owners)
  }

  private notice(owners: ReadonlySet<string>): void {
    if (owners.size > 0) {
      this.deps.changed({ botIds: [...owners], kinds: ['workers'] })
    }
  }

  forgetCatalog(): void {
    this.catalogSize = undefined
    this.discovered = false
  }

  clear(): void {
    this.byDispatch.clear()
    this.pending.clear()
    this.forgetCatalog()
  }
}
