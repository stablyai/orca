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

type RemovalOptions = {
  /** A deleted bot must release its binding even if reaction cleanup still fails. */
  force?: boolean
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
export async function removeFeishuLocal(
  context: RemovalContext,
  bot: string,
  options: RemovalOptions = {}
): Promise<void> {
  const { force = false } = options
  await context.opening
  let connection = context.active.get(bot)
  if (!connection) {
    if (force && context.failedRemovals.delete(bot)) {
      context.notify(bot)
    }
    return
  }
  if (context.stopping() && !force) {
    return
  }
  const pending = context.retiring.get(bot)
  if (pending) {
    if (!force) {
      await pending
      return
    }
    await pending.catch(() => {})
    connection = context.active.get(bot)
    if (!connection) {
      context.failedRemovals.delete(bot)
      context.notify(bot)
      return
    }
  }
  const removal = (async () => {
    if (force) {
      await clearReactionsBeforeStop(connection).catch(() => {})
      await connection.stop().catch(() => {})
    } else {
      let cleanupError: unknown
      try {
        await clearReactionsBeforeStop(connection)
      } catch (error) {
        cleanupError = error
      } finally {
        await connection.stop()
      }
      if (cleanupError !== undefined) {
        throw cleanupError
      }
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
