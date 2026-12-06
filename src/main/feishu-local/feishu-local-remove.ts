import type { FeishuStore } from './feishu-store-ops'
import { FEISHU_REACTION_CLEANUP_TIMEOUT_MS } from './feishu-connection-reaction-cleanup'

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

async function clearReactionsBeforeStop(connection: RemovalConnection): Promise<void> {
  const cleanup = connection.clearReactions().then(
    () => ({ ok: true as const }),
    (error: unknown) => ({ ok: false as const, error })
  )
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<{ ok: false; error: Error }>((resolve) => {
    timer = setTimeout(
      () =>
        resolve({
          ok: false,
          error: new Error('Feishu reaction cleanup timed out; disconnect can be retried')
        }),
      FEISHU_REACTION_CLEANUP_TIMEOUT_MS
    )
  })
  try {
    const outcome = await Promise.race([cleanup, timeout])
    if (!outcome.ok) {
      throw outcome.error
    }
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
  }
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
  const removal = (async () => {
    let cleanupFailed = false
    let cleanupError: unknown
    try {
      await clearReactionsBeforeStop(connection)
    } catch (error) {
      cleanupFailed = true
      cleanupError = error
    } finally {
      await connection.stop()
    }
    if (cleanupFailed) {
      throw cleanupError
    }
    await context.inbox.remove(context.scope, bot, connection.binding.account)
    context.failedRemovals.delete(bot)
    if (context.active.get(bot) === connection) {
      context.active.delete(bot)
    }
    context.notify(bot)
  })()
    .catch((error: unknown) => {
      context.failedRemovals.add(bot)
      context.notify(bot)
      throw error
    })
    .finally(() => context.retiring.delete(bot))
  context.retiring.set(bot, removal)
  await removal
}
