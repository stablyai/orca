// Hook state read from the execution host while shown and Orca is visible; after an owner action, or
// the host's botsChanged (a call's run started or ended), that host's readers read again. A healthy
// answer is shown again without asking for a while (createConnectionReadReuse).
import { useCallback, useSyncExternalStore } from 'react'
import { createConnectionReadReuse, type ConnectionReadStamp } from '@/lib/connection-read-reuse'
import { useHostConnectorAccount } from '@/lib/signed-in-orca-account'
import { installWindowVisibilityTimeoutPoller } from '@/lib/window-activity/window-visibility-timeout-poller'
import { executionHostIdForStructuredTarget } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  WebhookCallRow,
  WebhookSummary
} from '../../../../../shared/rpc-contract/webhooks-params'
import { callWebhookHost, webhookErrorCode, type WebhookErrorCode } from './webhook-host-client'

// The fallback for a change botsChanged doesn't cover, such as a call the cloud is still holding.
const REFRESH_MS = 30_000
// A host or cloud without webhooks won't gain them soon; ask far less often until it does.
const UNSUPPORTED_REFRESH_MS = 5 * 60_000
// Focus re-reads only a key due a read; an owner change waits at most this long after the last one.
const REREAD_COOLDOWN_MS = 1000
/** How often "last call 4 min ago" labels move on. */
export const WEBHOOK_AGO_TICK_MS = 30_000

export type WebhookRead<T> =
  | { status: 'loading' }
  /** refreshError: the latest read failed, so this is the last good answer. */
  | { status: 'ready'; value: T; refreshError: WebhookErrorCode | null }
  | { status: 'failed'; error: WebhookErrorCode }

const LOADING: WebhookRead<never> = { status: 'loading' }

// One read per key, shared by every card and row showing it, polled only while Orca is visible.
type Entry<T> = {
  hostId: ExecutionHostId
  read: WebhookRead<T>
  /** The answer's, when `healthy`. */
  kept: ConnectionReadStamp | null
  load: () => Promise<T>
  listeners: Set<() => void>
  // A host or cloud without webhooks is asked far less often.
  unsupported: boolean
  loading: boolean
  // A change arrived while a read was out; read once more after it.
  again: boolean
  poller: (() => void) & { refresh: () => void }
}

const readStores = new Set<{ changed: (hostId: ExecutionHostId) => void }>()
const webhookReads = createConnectionReadReuse(['automations', 'settings', 'bot'], (hostId) =>
  readStores.forEach((store) => store.changed(hostId))
)

/** After a rotate, secret change, pause, sample or delete: every shown card and row reads again. */
export function notifyWebhooksChanged(target: RuntimeClientTarget): void {
  webhookReads.changed(executionHostIdForStructuredTarget(target))
}

function nextRead<T>(previous: WebhookRead<T>, error: WebhookErrorCode): WebhookRead<T> {
  // A deleted hook is gone; any other failure keeps what was showing, with the reason beside it.
  return previous.status === 'ready' && error !== 'webhook_not_found'
    ? { ...previous, refreshError: error }
    : { status: 'failed', error }
}

/** A keyed store of one kind of host read; a key's inputs alone decide what it reads. With
 *  `pollWhile`, a key polls only while its answer needs it; owner actions and botsChanged still read.
 *  `healthy`: an answer shown again without asking (`webhookReads`). */
function hostReads<T>(
  healthy: (value: T) => boolean,
  pollWhile?: (value: T) => boolean
): (target: RuntimeClientTarget, key: string, read: () => Promise<T>) => WebhookRead<T> {
  const entries = new Map<string, Entry<T>>()

  /** On screen, or kept since it was. */
  function current(key: string): Entry<T> | undefined {
    const entry = entries.get(key)
    return entry && (entry.listeners.size > 0 || webhookReads.reusableFor(entry.kept) > 0)
      ? entry
      : undefined
  }

  async function refresh(entry: Entry<T>): Promise<void> {
    entry.loading = true
    const stamp = webhookReads.stamp(entry.hostId)
    entry.kept = null
    try {
      const value = await entry.load()
      entry.read = { status: 'ready', value, refreshError: null }
      entry.kept = healthy(value) ? stamp : null
      entry.unsupported = false
    } catch (error) {
      const code = webhookErrorCode(error)
      entry.read = nextRead(entry.read, code)
      entry.unsupported = code === 'host_needs_update' || code === 'webhooks_unavailable'
    } finally {
      entry.loading = false
    }
    if (entry.listeners.size === 0) {
      return
    }
    entry.listeners.forEach((listener) => listener())
    if (entry.again) {
      entry.again = false
      setTimeout(() => entry.poller.refresh(), 0)
    }
  }

  function subscribe(
    hostId: ExecutionHostId,
    key: string,
    load: () => Promise<T>,
    listener: () => void
  ): () => void {
    let entry = current(key)
    if (!entry) {
      const created: Entry<T> = {
        hostId,
        read: LOADING,
        kept: null,
        load,
        listeners: new Set(),
        unsupported: false,
        loading: false,
        again: false,
        poller: Object.assign(() => {}, { refresh: () => {} })
      }
      entries.set(key, created)
      entry = created
    }
    const subscribed = entry
    if (subscribed.listeners.size === 0) {
      subscribed.poller = installWindowVisibilityTimeoutPoller({
        run: ({ trigger }) =>
          trigger !== 'refresh' && webhookReads.reusableFor(subscribed.kept) > 0
            ? undefined
            : refresh(subscribed),
        getDelayMs: () => {
          if (pollWhile && subscribed.read.status !== 'loading') {
            if (subscribed.read.status === 'failed' || !pollWhile(subscribed.read.value)) {
              return null
            }
          }
          return subscribed.unsupported
            ? UNSUPPORTED_REFRESH_MS
            : webhookReads.reusableFor(subscribed.kept) || REFRESH_MS
        },
        cooldownMs: REREAD_COOLDOWN_MS
      })
    }
    subscribed.listeners.add(listener)
    return () => {
      subscribed.listeners.delete(listener)
      if (subscribed.listeners.size === 0) {
        subscribed.poller()
        // A read still out may yet be kept.
        if (!subscribed.loading && !current(key)) {
          entries.delete(key)
        }
      }
    }
  }

  const changed = (hostId: ExecutionHostId): void =>
    entries.forEach((entry) => {
      if (entry.hostId === hostId && entry.listeners.size > 0) {
        if (entry.loading) {
          entry.again = true
        } else {
          entry.poller.refresh()
        }
      }
    })
  readStores.add({ changed })

  return function useHostRead(target, readKey, read) {
    const hostId = executionHostIdForStructuredTarget(target)
    // Per account, so one account's answer never shows as another's.
    const key = `${useHostConnectorAccount(hostId)}|${readKey}`
    return useSyncExternalStore(
      // oxlint-disable-next-line react-hooks/exhaustive-deps -- SAFETY: the key names everything `read` reads, so a new key alone resubscribes.
      useCallback((listener: () => void) => subscribe(hostId, key, read, listener), [key]),
      () => current(key)?.read ?? LOADING
    )
  }
}

/** Working, or paused by the owner, with no call the cloud still holds. */
const hookHealthy = ({ state, pendingCalls }: WebhookSummary): boolean =>
  (state === 'live' || state === 'paused') && pendingCalls === 0

const useSummaryRead = hostReads<WebhookSummary>(hookHealthy)
const useHooksRead = hostReads<WebhookSummary[]>((hooks) => hooks.every(hookHealthy))
// Open to watch calls come in, so never kept.
const useCallsRead = hostReads<WebhookCallRow[]>(() => false)
// The saved-automation card needs a hook only until it's live, so it stops polling then.
const usePendingSummaryRead = hostReads<WebhookSummary>(
  hookHealthy,
  (summary) => summary.state === 'pending'
)

function targetKey(target: RuntimeClientTarget): string {
  return target.kind === 'local' ? 'local' : `env:${target.environmentId}`
}

/** One hook, for its chat card. */
export function useWebhookSummary(
  target: RuntimeClientTarget,
  hookId: string
): WebhookRead<WebhookSummary> {
  return useSummaryRead(target, `${targetKey(target)}|card|${hookId}`, () =>
    callWebhookHost(target, 'webhooks.card', { hookId })
  )
}

/** One hook, read again only while Orca Cloud hasn't taken it yet (or on a change); for a card
 *  that waits for the URL. */
export function usePendingWebhookSummary(
  target: RuntimeClientTarget,
  hookId: string
): WebhookRead<WebhookSummary> {
  return usePendingSummaryRead(target, `${targetKey(target)}|pending|${hookId}`, () =>
    callWebhookHost(target, 'webhooks.card', { hookId })
  )
}

/** A bot's hooks, for its Webhooks row. */
export function useBotWebhooks(
  target: RuntimeClientTarget,
  botId: string
): WebhookRead<WebhookSummary[]> {
  return useHooksRead(target, `${targetKey(target)}|list|${botId}`, () =>
    callWebhookHost(target, 'webhooks.list', { botId }).then((result) => result.hooks)
  )
}

/** A hook's recent calls; mounted only while its row is open. */
export function useWebhookCalls(
  target: RuntimeClientTarget,
  hookId: string
): WebhookRead<WebhookCallRow[]> {
  return useCallsRead(target, `${targetKey(target)}|calls|${hookId}`, () =>
    callWebhookHost(target, 'webhooks.calls', { hookId }).then((result) => result.calls)
  )
}
