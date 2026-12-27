import {
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  botChangeConcerns,
  readBotChangeScopeWithItems,
  type BotChangeInterest,
  type BotChangeScope
} from '../../../shared/bots/core/bot-change-scope'

/** Fans a host's `botsChanged` out to whichever bot views are open; `detail.hostId` names the host,
 *  `detail.scope` the bots and kinds of change it covers (absent from an older host: everything). */
export const BOTS_CHANGED_EVENT = 'orca:bots-changed'

export type BotsChangedDetail = { hostId: ExecutionHostId; scope?: BotChangeScope }

export function emitBotsChangedWindowEvent(hostId: ExecutionHostId, scope?: BotChangeScope): void {
  window.dispatchEvent(
    new CustomEvent<BotsChangedDetail>(BOTS_CHANGED_EVENT, {
      detail: { hostId, ...(scope ? { scope } : {}) }
    })
  )
}

// One read per notice, shared by every listener the window event reaches.
type ReceivedDetail = { readonly scope?: unknown }
const readScopes = new WeakMap<ReceivedDetail, BotChangeScope | undefined>()

function readDetailScope(detail: ReceivedDetail): BotChangeScope | undefined {
  if (!readScopes.has(detail)) {
    readScopes.set(
      detail,
      'scope' in detail ? readBotChangeScopeWithItems(detail.scope) : undefined
    )
  }
  return readScopes.get(detail)
}

type BotsChangedSubscription = {
  listener: (hostId: ExecutionHostId, scope: BotChangeScope | undefined) => void
  hostId: ExecutionHostId | undefined
  interest: BotChangeInterest | undefined
}

const subscriptions = new Set<BotsChangedSubscription>()

function dispatchBotsChanged(event: Event): void {
  const detail: unknown = event instanceof CustomEvent ? event.detail : undefined
  const changed =
    detail && typeof detail === 'object' && 'hostId' in detail && typeof detail.hostId === 'string'
      ? normalizeExecutionHostId(detail.hostId)
      : null
  if (!changed) {
    return
  }
  const scope = detail && typeof detail === 'object' ? readDetailScope(detail) : undefined
  for (const sub of Array.from(subscriptions)) {
    if (!subscriptions.has(sub)) {
      continue
    }
    if (sub.hostId !== undefined && changed !== sub.hostId) {
      continue
    }
    if (!sub.interest || botChangeConcerns(scope, sub.interest)) {
      try {
        sub.listener(changed, scope)
      } catch (error) {
        console.error('[bots] bots-changed listener failed:', error)
      }
    }
  }
}

/**
 * Hears each host's bots change. With `hostId`, only that host's changes call `listener`, so a
 * view of one bot or one host never re-reads on another host's change; with `interest`, only a
 * change to that bot (or any bot, for a host-wide view) of a kind it shows. `listener` gets the
 * notice's scope too (undefined from an older host).
 */
export function onBotsChanged(
  listener: (hostId: ExecutionHostId, scope: BotChangeScope | undefined) => void,
  hostId?: ExecutionHostId,
  interest?: BotChangeInterest
): () => void {
  const sub: BotsChangedSubscription = { listener, hostId, interest }
  if (subscriptions.size === 0) {
    window.addEventListener(BOTS_CHANGED_EVENT, dispatchBotsChanged)
  }
  subscriptions.add(sub)
  return () => {
    if (subscriptions.delete(sub) && subscriptions.size === 0) {
      window.removeEventListener(BOTS_CHANGED_EVENT, dispatchBotsChanged)
    }
  }
}
