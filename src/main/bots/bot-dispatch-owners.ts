import type { Bot } from '../../shared/bot-types'
import type { BotDispatchPlacement, DispatchCreatorKind } from './bot-chat-dispatches'
import type { BotChatTreeEntry } from './bot-chat-tree-entry'
import type { DispatchCreatorLink } from '../runtime/orchestration/db/dispatch-context/dispatch-links-by-id'

const NO_OWNERS: ReadonlySet<string> = new Set()

export class BotDispatchOwners {
  private readonly byDispatch = new Map<string, Set<string>>()
  private readonly byCreator = {
    session: new Map<string, Set<string>>(),
    pane: new Map<string, Set<string>>()
  }
  catalogSize: number | undefined

  add(botId: string, dispatchId: string): void {
    addOwner(this.byDispatch, dispatchId, botId)
  }

  addCreator(botId: string, kind: DispatchCreatorKind, id: string): void {
    addOwner(this.byCreator[kind], id, botId)
  }

  candidates(link: DispatchCreatorLink): ReadonlySet<string> {
    return new Set([
      ...(this.byDispatch.get(link.id) ?? []),
      ...(this.byCreator.session.get(link.creatorOrcaSessionId ?? '') ?? []),
      ...(this.byCreator.pane.get(link.creatorPaneKey ?? '') ?? [])
    ])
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
    const creators = next.creatorKeys()
    for (const id of creators.sessions) {
      this.addCreator(botId, 'session', id)
    }
    for (const id of creators.panes) {
      this.addCreator(botId, 'pane', id)
    }
    entries.set(botId, entry)
  }

  private forget(botId: string, previous: BotDispatchPlacement, next?: BotDispatchPlacement): void {
    for (const id of previous.dispatchIds()) {
      if (!next?.has(id)) {
        removeOwner(this.byDispatch, id, botId)
      }
    }
    const creators = previous.creatorKeys()
    for (const id of creators.sessions) {
      if (!next?.hasCreatorSession(id)) {
        removeOwner(this.byCreator.session, id, botId)
      }
    }
    for (const id of creators.panes) {
      if (!next?.hasCreatorPane(id)) {
        removeOwner(this.byCreator.pane, id, botId)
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
    this.byCreator.session.clear()
    this.byCreator.pane.clear()
    this.catalogSize = undefined
  }
}

function addOwner(index: Map<string, Set<string>>, id: string, botId: string): void {
  let owners = index.get(id)
  if (!owners) {
    owners = new Set()
    index.set(id, owners)
  }
  owners.add(botId)
}

function removeOwner(index: Map<string, Set<string>>, id: string, botId: string): void {
  const owners = index.get(id)
  if (owners?.delete(botId) && owners.size === 0) {
    index.delete(id)
  }
}
