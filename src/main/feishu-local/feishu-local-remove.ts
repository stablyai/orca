import type { FeishuStore } from './feishu-store-ops'

type RemovalConnection = {
  binding: { account: string }
  clearReactions(): Promise<void>
  stop(): Promise<void>
}

type RemovalContext = {
  opening: Promise<void>
  stopping: () => boolean
  active: Map<string, RemovalConnection>
  retiring: Map<string, Promise<void>>
  failedRemovals: Set<string>
  inbox: Pick<FeishuStore, 'remove'>
  scope: string
  notify: (bot: string) => void
}

/** Stops the bot's listener and drops its local binding. */
export async function removeFeishuLocal(context: RemovalContext, bot: string): Promise<void> {
  await context.opening
  const connection = context.active.get(bot)
  if (!connection || context.stopping()) {
    return
  }
  const pending = context.retiring.get(bot)
  if (pending) {
    await pending
    return
  }
  const removal = connection
    .clearReactions()
    .then(() => connection.stop())
    .then(async () => {
      await context.inbox.remove(context.scope, bot, connection.binding.account)
      context.failedRemovals.delete(bot)
      if (context.active.get(bot) === connection) {
        context.active.delete(bot)
      }
      context.notify(bot)
    })
    .catch((error: unknown) => {
      context.failedRemovals.add(bot)
      context.notify(bot)
      throw error
    })
    .finally(() => context.retiring.delete(bot))
  context.retiring.set(bot, removal)
  await removal
}
