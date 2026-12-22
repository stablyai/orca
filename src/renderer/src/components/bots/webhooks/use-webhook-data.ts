// Hook state read from the execution host while shown and Orca is visible; after an owner action, or
// the host's botsChanged (a call's run started or ended), that host's readers read again. An answer
// with nothing under way is shown for a while without asking (createConnectionReadReuse).
import { useCallback, useSyncExternalStore } from 'react'
import { createConnectionReadReuse, type ConnectionReadStamp } from '@/lib/connection-read-reuse'
import { hostConnectorAccount } from '@/lib/signed-in-orca-account'
import { installWindowVisibilityTimeoutPoller } from '@/lib/window-activity/window-visibility-timeout-poller'
import { executionHostIdForStructuredTarget } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type {
  WebhookCallRow,
  WebhookSummary
} from '../../../../../shared/rpc-contract/webhooks-params'
import { callWebhookHost, webhookErrorCode, type WebhookErrorCode } from './webhook-host-client'

// While something is under way, such as a new hook or a call the cloud is still holding.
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

type LastRead<T> = {
  read: WebhookRead<T>
  /** The answer's, when it is one to show again without asking. */
  reusable: ConnectionReadStamp | null
}

// One read per key, shared by every card and row showing it, polled only while Orca is visible.
type Entry<T> = LastRead<T> & {
  hostId: ExecutionHostId
  account: string | null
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
 *  `settled`: an answer with nothing under way, shown again without asking (`webhookReads`). */
function hostReads<T>({
  pollWhile,
  settled
}: {
  pollWhile?: (value: T) => boolean
  settled?: (value: T) => boolean
} = {}): (target: RuntimeClientTarget, key: string, read: () => Promise<T>) => WebhookRead<T> {
  const entries = new Map<string, Entry<T>>()
  // Answers nothing shows any more, still good for the next surface that does.
  const left = new Map<string, LastRead<T>>()

  async function refresh(key: string, entry: Entry<T>): Promise<void> {
    entry.loading = true
    const stamp = webhookReads.stamp(entry.hostId)
    // Read as an account since signed out: another's never shows.
    const ours = (): boolean => stamp.account === hostConnectorAccount(entry.hostId)
    try {
      const value = await entry.load()
      if (ours()) {
        entry.read = { status: 'ready', value, refreshError: null }
        entry.reusable = settled?.(value) ? stamp : null
        entry.unsupported = false
      }
    } catch (error) {
      if (ours()) {
        const code = webhookErrorCode(error)
        entry.read = nextRead(entry.read, code)
        entry.unsupported = code === 'host_needs_update' || code === 'webhooks_unavailable'
      }
    } finally {
      entry.loading = false
    }
    if (entries.get(key) !== entry) {
      leave(key, entry)
      return
    }
    entry.listeners.forEach((listener) => listener())
    if (entry.again) {
      entry.again = false
      setTimeout(() => entry.poller.refresh(), 0)
    }
  }

  function leave(key: string, { read, reusable }: LastRead<T>): void {
    for (const other of left.keys()) {
      if (!shownAgain(other)) {
        left.delete(other)
      }
    }
    if (!entries.has(key)) {
      left.set(key, { read, reusable })
    }
  }

  /** An answer still good after its last reader left. */
  function shownAgain(key: string): LastRead<T> | null {
    const last = left.get(key)
    return last && webhookReads.reusableFor(last.reusable) > 0 ? last : null
  }

  function subscribe(
    hostId: ExecutionHostId,
    key: string,
    load: () => Promise<T>,
    listener: () => void
  ): () => void {
    let entry = entries.get(key)
    if (!entry) {
      const created: Entry<T> = {
        ...(shownAgain(key) ?? { read: LOADING, reusable: null }),
        hostId,
        account: hostConnectorAccount(hostId),
        load,
        listeners: new Set(),
        unsupported: false,
        loading: false,
        again: false,
        poller: Object.assign(() => {}, { refresh: () => {} })
      }
      entries.set(key, created)
      created.poller = installWindowVisibilityTimeoutPoller({
        run: ({ trigger }) =>
          trigger !== 'refresh' && webhookReads.reusableFor(created.reusable) > 0
            ? undefined
            : refresh(key, created),
        getDelayMs: () => {
          if (pollWhile && created.read.status !== 'loading') {
            if (created.read.status === 'failed' || !pollWhile(created.read.value)) {
              return null
            }
          }
          return created.unsupported
            ? UNSUPPORTED_REFRESH_MS
            : webhookReads.reusableFor(created.reusable) || REFRESH_MS
        },
        cooldownMs: REREAD_COOLDOWN_MS
      })
      entry = created
    }
    const subscribed = entry
    subscribed.listeners.add(listener)
    return () => {
      subscribed.listeners.delete(listener)
      if (subscribed.listeners.size === 0) {
        subscribed.poller()
        entries.delete(key)
        leave(key, subscribed)
      }
    }
  }

  const changed = (hostId: ExecutionHostId): void =>
    entries.forEach((entry) => {
      if (entry.hostId !== hostId) {
        return
      }
      const account = hostConnectorAccount(hostId)
      if (entry.account !== account) {
        entry.account = account
        entry.read = LOADING
        entry.reusable = null
        entry.listeners.forEach((listener) => listener())
      }
      if (entry.loading) {
        entry.again = true
      } else {
        entry.poller.refresh()
      }
    })
  readStores.add({ changed })

  return function useHostRead(target, key, read) {
    return useSyncExternalStore(
      useCallback(
        (listener: () => void) =>
          subscribe(executionHostIdForStructuredTarget(target), key, read, listener),
        // oxlint-disable-next-line react-hooks/exhaustive-deps -- SAFETY: the key names the target and everything `read` reads, so a new key alone resubscribes.
        [key]
      ),
      () => entries.get(key)?.read ?? shownAgain(key)?.read ?? LOADING
    )
  }
}

/** Orca Cloud has the hook, and holds no call of it. */
const hookSettled = (hook: WebhookSummary): boolean =>
  hook.state !== 'pending' && hook.pendingCalls === 0

const useSummaryRead = hostReads<WebhookSummary>({ settled: hookSettled })
const useHooksRead = hostReads<WebhookSummary[]>({ settled: (hooks) => hooks.every(hookSettled) })
// Open to watch calls come in, so it always follows them.
const useCallsRead = hostReads<WebhookCallRow[]>()
// The saved-automation card needs a hook only until it's live, so it stops polling then.
const usePendingSummaryRead = hostReads<WebhookSummary>({
  pollWhile: (summary) => summary.state === 'pending',
  settled: hookSettled
})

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
