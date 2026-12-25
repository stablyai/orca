import { botHostKey } from '../../../shared/bots/hosts/bot-host-key'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { BotHostEntry } from './bot-catalog-host-entry'

const attentionListeners = new Set<(key: string) => void>()
const askSets = new WeakMap<readonly string[], ReadonlySet<string>>()

export function askSet(ids: readonly string[]) {
  let set = askSets.get(ids)
  if (!set) {
    set = new Set(ids)
    askSets.set(ids, set)
  }
  return set
}

export function subscribeBotAttention(listener: (key: string) => void): () => void {
  attentionListeners.add(listener)
  return () => attentionListeners.delete(listener)
}

// Compare sparse host answers once, only while a folded folder is listening.
export function publishAttention(
  hostId: ExecutionHostId,
  entry: BotHostEntry,
  before: BotHostEntry['needsYou'],
  asks: readonly string[]
) {
  if (!attentionListeners.size) {
    return
  }
  const notify = (id: string) => {
    const key = botHostKey(hostId, id)
    attentionListeners.forEach((listener) => listener(key))
  }
  const old = before?.counts
  const next = entry.needsYou?.counts
  if (old !== next) {
    for (const id in old) {
      if (old[id] !== next?.[id]) {
        notify(id)
      }
    }
    for (const id in next) {
      if (old?.[id] === undefined) {
        notify(id)
      }
    }
  }
  if (asks !== entry.pairedServerAskBotIds) {
    const previous = askSet(asks)
    const current = askSet(entry.pairedServerAskBotIds)
    for (const id of previous) {
      if (!current.has(id)) {
        notify(id)
      }
    }
    for (const id of current) {
      if (!previous.has(id)) {
        notify(id)
      }
    }
  }
}
