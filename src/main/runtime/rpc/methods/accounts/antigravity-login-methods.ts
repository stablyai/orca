import { randomUUID } from 'node:crypto'
import { defineMethod, defineStreamingMethod, type RpcContext } from '../../core'
import { AntigravityLoginUnsubscribeParams } from '#shared/rpc-contract/accounts/antigravity-accounts-params'
import {
  agyLoginRevision,
  followAgyLoginChanges
} from '../../../../antigravity/login/agy-login-change-watch'

// A menu reopened within this reuses the host's login watch instead of registering it again.
const LOGIN_WATCH_LINGER_MS = 30_000

/** Ends with its connection, an aborted request, or `accounts.antigravityLoginUnsubscribe` naming
 *  its request id, which a remote client sharing its control connection sends. */
function bindLoginStream(
  ctx: RpcContext,
  subscriptionId: string,
  onClose: () => void
): { isClosed: () => boolean } {
  let closed = false
  const onAbort = (): void => registration.releaseIfCurrent()
  const registration = ctx.runtime.parts.events.subscriptions.registerOwned(
    subscriptionId,
    () => {
      closed = true
      ctx.signal?.removeEventListener('abort', onAbort)
      onClose()
    },
    ctx.connectionId,
    ctx.requestId
  )
  ctx.signal?.addEventListener('abort', onAbort, { once: true })
  if (ctx.signal?.aborted) {
    onAbort()
  }
  return { isClosed: () => closed }
}

/** Settings' host account rows follow agy's stored login through these, so they show a login
 *  agy wrote elsewhere (a terminal sign-in, a token refresh) without a Refresh. */
export const ANTIGRAVITY_LOGIN_METHODS = [
  defineStreamingMethod({
    // Settings' host account rows follow it; usage-limited Antigravity chats on agy's own login
    // also subscribe on the host while blocked.
    name: 'accounts.antigravityLoginSubscribe',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (_, ctx, emit) => {
      const frame = ctx.requestId ? `:${ctx.requestId}` : ''
      const subscriptionId = `antigravityLogin:${ctx.connectionId ?? 'local'}${frame}`
      let dispose = (): void => {}
      const stream = bindLoginStream(ctx, subscriptionId, () => dispose())
      if (stream.isClosed()) {
        return
      }
      // Names this follow, so a client whose connection replays the subscription, or that reaches a
      // restarted host, sees a new follow rather than an old count.
      const followId = randomUUID()
      const following = followAgyLoginChanges(
        (loginRevision) => emit({ loginRevision, followId }),
        LOGIN_WATCH_LINGER_MS
      )
      dispose = following.release
      // The first frame comes once a change would be seen, so a read after it misses none.
      await following.ready
      if (!stream.isClosed()) {
        emit({ loginRevision: agyLoginRevision(), followId })
      }
    }
  }),
  defineMethod({
    name: 'accounts.antigravityLoginUnsubscribe',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: AntigravityLoginUnsubscribeParams,
    handler: async ({ subscriptionId }, ctx) => {
      ctx.runtime.parts.events.subscriptions.releaseByRequest(ctx.connectionId, subscriptionId)
      return { unsubscribed: true }
    }
  })
] as const
