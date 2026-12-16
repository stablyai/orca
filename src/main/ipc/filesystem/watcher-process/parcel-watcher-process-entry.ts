// Isolate native watcher teardown crashes so they cannot kill the app and its agent sessions (#7547).
import { realpathSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import type * as ParcelWatcher from '@parcel/watcher'
import { withMacosProtectedWatchExclusions } from './root-paths/macos-protected-watch-exclusions'
import { withDefaultParcelWatcherBackend } from './native-subscriptions/parcel-watcher-backend'
import { loadParcelWatcher } from './native-subscriptions/parcel-watcher-module-loader'
import { isCurrentDocumentDirectory } from '../access/local-document-directory'
import { startShallowWatcher } from './native-subscriptions/parcel-watcher-shallow-subscription'
import { globIgnoreToRegExp, isGlobIgnoreEntry } from './native-subscriptions/shallow-ignore-glob'
import { detectShallowWatchDelivery } from './native-subscriptions/shallow-watch-delivery-probe'
import { startWatcherDeliveryCanary } from './event-delivery/parcel-watcher-delivery-canary'
import {
  createWatcherProcessEventDeliveryQueue,
  isParcelWatcherRescanRequiredError,
  type WatcherProcessEventDeliveryQueue
} from './event-delivery/parcel-watcher-event-delivery'
import type {
  HostToWatcherMessage,
  WatcherProcessDeliveryOptions,
  WatcherProcessSubscribeOptions,
  WatcherToHostMessage
} from './parcel-watcher-process-protocol'
import { errorMessage } from '../../../../shared/errors/error-message'
import { WATCHER_ROOT_DELETED } from './parcel-watcher-process-failure'

type WatcherSubscription = {
  unsubscribe: () => Promise<void>
}

function filterShallowIncludes(dir: string, opts: WatcherProcessSubscribeOptions): string[] {
  const includes = opts.include ?? []
  if (includes.length === 0) {
    return []
  }
  const caseInsensitive = process.platform === 'win32' || process.platform === 'darwin'
  const norm = (value: string): string => (caseInsensitive ? value.toLowerCase() : value)
  const ignoredPaths = [
    ...(opts.ignorePaths ?? []),
    ...(opts.ignore ?? []).filter((entry) => !isGlobIgnoreEntry(entry))
  ].map((entry) => norm(resolve(dir, entry)))
  const ignoredRegexes = [
    ...(opts.ignoreGlobs ?? []).map((pattern) => new RegExp(`^(?:${pattern})$`)),
    ...(opts.ignore ?? [])
      .filter((entry) => isGlobIgnoreEntry(entry))
      .map((pattern) => globIgnoreToRegExp(pattern, caseInsensitive))
  ]
  return includes.filter((inc) => {
    const abs = norm(resolve(dir, inc))
    if (ignoredPaths.some((prefix) => abs === prefix || abs.startsWith(`${prefix}${sep}`))) {
      return false
    }
    const rel = process.platform === 'win32' ? inc.replace(/\\/g, '/') : inc
    return !ignoredRegexes.some((re) => re.test(rel))
  })
}

function main(): void {
  const send = (message: WatcherToHostMessage): void => {
    try {
      process.send?.(message, () => undefined)
    } catch {
      // Host is gone; the disconnect handler below exits this process.
    }
  }

  const sendEventWithBackpressure = (message: WatcherToHostMessage): Promise<void> => {
    return new Promise((resolve) => {
      let settled = false
      const finish = (): void => {
        if (!settled) {
          settled = true
          resolve()
        }
      }
      try {
        const accepted = process.send?.(message, finish)
        if (accepted !== false) {
          finish()
        }
      } catch {
        finish()
      }
    })
  }

  // Keep pending subscribes so racing unsubscribe waits for the handle and releases Windows directory locks.
  const subscriptions = new Map<number, Promise<WatcherSubscription | null>>()
  const liveSubscriptionIds = new Set<number>()
  const eventDeliveries = new Map<number, WatcherProcessEventDeliveryQueue>()
  let pendingCrawlStartedAt: number | null = null
  let activeSubscriptionCrawlId: number | null = null
  let subscriptionActivityRevision = 0
  let lastNativeCallbackAt = 0
  let nativeLifecycleTail = Promise.resolve()

  // Native subscribes run one at a time under runNativeWatcherLifecycleExclusive.
  const beginSubscriptionCrawl = (): void => {
    pendingCrawlStartedAt = Date.now()
    subscriptionActivityRevision++
  }

  const finishSubscriptionCrawl = (): void => {
    pendingCrawlStartedAt = null
    subscriptionActivityRevision++
  }

  const runNativeWatcherLifecycleExclusive = <T>(operation: () => Promise<T>): Promise<T> => {
    const ready = nativeLifecycleTail
    let release: () => void
    nativeLifecycleTail = new Promise((resolve) => {
      release = resolve
    })
    return ready.then(operation).finally(() => release())
  }

  const handleSubscribe = async (
    id: number,
    dir: string,
    opts: WatcherProcessSubscribeOptions,
    delivery: WatcherProcessDeliveryOptions | undefined
  ): Promise<WatcherSubscription | null> => {
    let rootDeleted = false
    let documentSetupFailure: Error | undefined
    const eventDelivery = createWatcherProcessEventDeliveryQueue(
      delivery,
      async (events) => {
        await sendEventWithBackpressure(
          events === null ? { op: 'overflow', id } : { op: 'events', id, events }
        )
      },
      (deliveryError) => {
        send({ op: 'watch-error', id, message: errorMessage(deliveryError) })
      }
    )
    eventDeliveries.set(id, eventDelivery)
    try {
      const subscription = await runNativeWatcherLifecycleExclusive(async () => {
        if (!subscriptions.has(id)) {
          return null
        }
        // Closing a floating tab during the delivery probe can wait for setup without killing project watches.
        const documents = opts.mode === 'shallow' && opts.localDocuments
        activeSubscriptionCrawlId = documents ? null : id
        beginSubscriptionCrawl()
        send({ op: 'subscribe-started', id })
        try {
          if (opts.mode === 'shallow') {
            // Successful registration does not prove delivery; fail so callers can poll.
            if (!(await detectShallowWatchDelivery())) {
              throw new Error('Shallow watcher delivery unavailable on this host')
            }
            if (documents && !(await isCurrentDocumentDirectory(dir))) {
              throw new Error('Floating document directory changed')
            }
            if (documents && !subscriptions.has(id)) {
              return null
            }
            return startShallowWatcher(
              dir,
              filterShallowIncludes(dir, opts),
              eventDelivery.enqueue,
              (error) => {
                if (documents && !liveSubscriptionIds.has(id)) {
                  documentSetupFailure = error
                } else {
                  send({ op: 'watch-error', id, message: errorMessage(error) })
                }
              },
              documents
            )
          }
          const watcher = await loadParcelWatcher()
          return await watcher.subscribe(
            dir,
            (err, events) => {
              lastNativeCallbackAt = Date.now()
              if (rootDeleted) {
                return
              }
              if (err && !isParcelWatcherRescanRequiredError(err)) {
                send({ op: 'watch-error', id, message: errorMessage(err) })
                return
              }
              rootDeleted = events.some((event) => event.type === 'delete' && event.path === dir)
              if (err) {
                eventDelivery.overflow()
              } else {
                eventDelivery.enqueue(events)
              }
              if (rootDeleted) {
                // Native backends stop deleted roots without reporting an error.
                void eventDelivery
                  .flush()
                  .then(() => send({ op: 'watch-error', id, message: WATCHER_ROOT_DELETED }))
              }
            },
            withDefaultParcelWatcherBackend(opts as ParcelWatcher.Options)
          )
        } finally {
          activeSubscriptionCrawlId = null
          finishSubscriptionCrawl()
        }
      })
      // A synchronous open error during replay must reject this subscription without restarting the shared child.
      if (documentSetupFailure) {
        await subscription?.unsubscribe()
        throw documentSetupFailure
      }
      // Unsubscribe may have removed ownership while subscribe was crawling.
      const stillOwned = subscriptions.has(id)
      if (stillOwned) {
        liveSubscriptionIds.add(id)
        send({ op: 'subscribed', id })
      }
      return subscription
    } catch (err) {
      const stillOwned = subscriptions.has(id)
      eventDelivery.close()
      eventDeliveries.delete(id)
      subscriptions.delete(id)
      liveSubscriptionIds.delete(id)
      if (stillOwned) {
        send({ op: 'subscribe-failed', id, message: errorMessage(err) })
      }
      return null
    }
  }

  const handleUnsubscribe = async (id: number): Promise<void> => {
    // Invalidate this probe, but keep future probes armed to catch teardown deadlocks.
    subscriptionActivityRevision++
    const pending = subscriptions.get(id)
    subscriptions.delete(id)
    liveSubscriptionIds.delete(id)
    eventDeliveries.get(id)?.close()
    eventDeliveries.delete(id)
    try {
      // Mirror Parcel's crawl/teardown mutex ordering so neither masks a canary miss.
      await runNativeWatcherLifecycleExclusive(async () => {
        const subscription = await pending
        await subscription?.unsubscribe()
      })
    } catch (err) {
      const message = errorMessage(err)
      process.stderr.write(`[parcel-watcher-process] unsubscribe ${id} failed: ${message}\n`)
      send({ op: 'unsubscribe-failed', id, message })
      return
    } finally {
      subscriptionActivityRevision++
    }
    send({ op: 'unsubscribed', id })
  }

  const handleCancelSubscribe = (id: number): void => {
    // In-flight native crawls cannot be cancelled safely; have the host kill this child.
    if (activeSubscriptionCrawlId === id) {
      subscriptions.delete(id)
      liveSubscriptionIds.delete(id)
      eventDeliveries.get(id)?.close()
      eventDeliveries.delete(id)
      send({ op: 'cancel-requires-restart', id })
      return
    }
    // A completed crawl still owns a handle; reuse unsubscribe to release it and any Windows directory lock.
    void handleUnsubscribe(id)
  }

  process.on('message', (message: HostToWatcherMessage) => {
    if (!message || typeof message !== 'object') {
      return
    }
    if (message.op === 'subscribe') {
      subscriptions.set(
        message.id,
        handleSubscribe(
          message.id,
          message.dir,
          // The host resolves recursive roots; decide exclusions here, off Electron main.
          withMacosProtectedWatchExclusions(message.dir, message.opts, {
            realpath: realpathSync.native
          }),
          message.delivery
        )
      )
      return
    }
    if (message.op === 'unsubscribe') {
      void handleUnsubscribe(message.id)
      return
    }
    if (message.op === 'cancel-subscribe') {
      handleCancelSubscribe(message.id)
    }
  })

  void startWatcherDeliveryCanary(
    () => ({
      revision: subscriptionActivityRevision,
      liveSubscriptions: liveSubscriptionIds.size,
      pendingCrawlStartedAt,
      lastNativeCallbackAt
    }),
    (state) => send({ op: 'delivery-health', state })
  )

  // Process death releases watcher handles without crash-prone native teardown.
  process.on('disconnect', () => {
    process.exit(0)
  })
}

main()
