import type { Bot } from '../../../shared/bot-types'
import type { BotDispatchPlacement } from './bot-chat-dispatches'
import type { BotChatTreeEntry } from '../chat-tree/bot-chat-tree-entry'

const NO_OWNERS: ReadonlySet<string> = new Set()

export class BotDispatchOwners {
  private readonly byDispatch = new Map<string, Set<string>>()
  catalogSize: number | undefined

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

  get(
    dispatchId: string,
    readBots: number,
    followingRecords: boolean
  ): ReadonlySet<string> | undefined {
    return (
      this.byDispatch.get(dispatchId) ??
      (readBots === this.catalogSize && followingRecords ? NO_OWNERS : undefined)
    )
  }

  clear(): void {
    this.byDispatch.clear()
    this.catalogSize = undefined
  }
}
