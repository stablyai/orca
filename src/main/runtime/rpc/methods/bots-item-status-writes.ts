import { BotItemError } from '../../../bots/items/bot-item-error'
import type { RpcContext } from '../core'

// Catalog edits and item writes reach different stores. Keep the final catalog read and
// the worker's commit together on this host, without queuing ordinary item writes.
const tails = new Map<string, Promise<void>>()

export function withStatusWrite<T>(botId: string, write: () => Promise<T>): Promise<T> {
  const run = (tails.get(botId) ?? Promise.resolve()).then(write)
  const tail = run.then(
    () => {},
    () => {}
  )
  tails.set(botId, tail)
  void tail.then(() => {
    if (tails.get(botId) === tail) {
      tails.delete(botId)
    }
  })
  return run
}

export function assignItemStatus<T>(
  context: RpcContext,
  botId: string | undefined,
  key: string | undefined,
  write: () => Promise<T>
): Promise<T> {
  if (!key) {
    return write()
  }
  if (!botId) {
    throw new BotItemError('invalid_argument', 'Name the bot for this custom status.')
  }
  return withStatusWrite(botId, () => {
    const bot = context.runtime.bots.list().find((entry) => entry.id === botId)
    if (!bot?.itemStatuses?.some((row) => row.key === key && !row.archived)) {
      throw new BotItemError('invalid_argument', 'Unknown or archived custom status for this bot.')
    }
    return write()
  })
}
