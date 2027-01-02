import { tellChatReadListeners } from './chat-read-listener-guard'
import { createReadOwnerTransport } from './structured-agent-session-read-owner-transport'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { createStructuredAgentSessionPRLinkObserver } from './structured-agent-session-pr-link-observer'
import { createReadOwnerCommandCredit } from './structured-agent-session-read-owner-command-credit'
import { createReadOwnerReplyTextInterest } from './structured-agent-session-reply-text-interest'

import { createStructuredAgentSessionReadActivity } from './structured-agent-session-read-activity'
import { createStructuredAgentSessionOlderPageLoader } from './structured-agent-session-older-page-loader'
import {
  createReadOwnerStaging,
  createStructuredAgentSessionReadSnapshotStore
} from './structured-agent-session-read-snapshot-store'
import { NATIVE_CHAT_INITIAL_LIMIT } from './native-chat-pagination'
import { ownItemLimitFrom } from '#shared/agent-session/view/structured-agent-session-item-retention'
import { hasExcessStructuredAgentSessionHistory } from '#shared/agent-session/view/live-read/structured-agent-session-history-retention'
import type {
  StructuredAgentSessionReadOwner,
  StructuredAgentSessionReadEffects,
  StructuredAgentSessionReadSnapshot
} from './structured-agent-session-read-owner-contract'
import {
  createStructuredReadOwnerForwarder,
  enforceParkedReleasedReadOwnerLimit,
  forgetStructuredReadOwner
} from './structured-agent-session-read-owner-registry'
import { buildCompactWarmReadSnapshot } from './structured-agent-session-warm-snapshot'

export function createReadOwner(
  key: string,
  sessionId: string,
  target: RuntimeClientTarget | null,
  initialSnapshot?: StructuredAgentSessionReadSnapshot
): StructuredAgentSessionReadOwner {
  const activations = new Map<symbol, StructuredAgentSessionReadEffects>()
  const listeners = new Set<() => void>()
  const commandListeners = new Set<() => void>()
  const historyReaders = new Set<symbol>()
  let disposed = false
  let parked = false
  let preserveInitialPage = initialSnapshot?.preserveInitialPage ?? false
  // Only a chat a transcript showed is worth keeping for a fast reopen; prompt and tool-step readers aren't.
  let shownAsTranscript = initialSnapshot?.state.epoch !== null && initialSnapshot !== undefined
  const store = createStructuredAgentSessionReadSnapshotStore({
    emit: () => tellChatReadListeners('transcript', listeners),
    observeActivity: (state) => activity.observe(state),
    canTrim: () => !disposed && !parked && historyReaders.size === 0,
    initialSnapshot
  })
  const { getWorkingSnapshot, trimUnusedHistory } = store
  const { beginStaging, releaseStaging, apply, waitForStaging } = createReadOwnerStaging({
    sessionId,
    store,
    flushPending: () => transport.flushPending()
  })
  // A page left at the end can take more rows than the initial window when folded; a journal reset ends it.
  let leftPage: { epoch: string | null; sequence: number } | null = null
  const releasedOwnLimit = (): number => {
    const { epoch, items } = getWorkingSnapshot().state
    return leftPage?.epoch === epoch
      ? Math.max(NATIVE_CHAT_INITIAL_LIMIT, ownItemLimitFrom(items, leftPage.sequence))
      : NATIVE_CHAT_INITIAL_LIMIT
  }
  const activity = createStructuredAgentSessionReadActivity(
    () => !disposed,
    () => getWorkingSnapshot().state,
    () => deleteIfUnused()
  )
  const commandCredit = createReadOwnerCommandCredit(store.markStale)
  const transport = createReadOwnerTransport(target, sessionId, {
    getSnapshot: getWorkingSnapshot,
    getReplyTextInterest: () => replyTextInterest,
    apply,
    waitForStaging,
    setProviderSession: store.setProviderSession,
    commandListeners,
    observePRLinks: target
      ? createStructuredAgentSessionPRLinkObserver(sessionId, target)
      : () => {},
    commandCredit,
    invalidateOlderPages: store.invalidateOlderPages
  })
  // Tool-step and prompt readers share the read but draw no reply text, so they take no live text.
  const replyTextInterest = createReadOwnerReplyTextInterest(sessionId, activations)

  let owner: StructuredAgentSessionReadOwner
  let retained = 0
  const isUnused = (): boolean =>
    activations.size + listeners.size + commandListeners.size + retained === 0 &&
    !activity.retained()
  const deleteIfUnused = (): void => {
    if (isUnused()) {
      const keepWarm = !disposed && shownAsTranscript && getWorkingSnapshot().state.epoch !== null
      if (keepWarm) {
        // Kept without a reader: only the page last shown, so each kept chat stays small.
        trimUnusedHistory(releasedOwnLimit())
      }
      forgetStructuredReadOwner(key, owner, keepWarm)
    }
  }
  const fwd = createStructuredReadOwnerForwarder(
    key,
    () => owner,
    () => disposed
  )
  const subscribeTo = (
    collection: Set<() => void>,
    listener: () => void,
    forward: (canonical: StructuredAgentSessionReadOwner) => () => void
  ): (() => void) =>
    fwd.onLiveCleanup(forward, () => {
      collection.add(listener)
      return () => {
        collection.delete(listener)
        deleteIfUnused()
      }
    })
  const startTransport = (effects: StructuredAgentSessionReadEffects): void => {
    if (getWorkingSnapshot().state.epoch !== null) {
      beginStaging()
    }
    transport.start(effects)
  }
  const stopTransport = (): void => {
    transport.stop()
    releaseStaging(false)
  }
  const clearResources = (): void => {
    parked = false
    activity.dispose()
    historyReaders.clear()
    activations.clear()
    listeners.clear()
    commandListeners.clear()
    replyTextInterest.clear()
    stopTransport()
  }
  const loadOlderLocal = createStructuredAgentSessionOlderPageLoader({
    target,
    sessionId,
    getSnapshot: getWorkingSnapshot,
    setSnapshot: store.setSnapshot,
    apply,
    captureHistoryReadGuard: () => {
      const stopped = transport.captureHistoryReadGuard()
      const generation = getWorkingSnapshot().olderHistoryGeneration
      return () => stopped() || generation !== getWorkingSnapshot().olderHistoryGeneration
    }
  })
  const releaseHistoryReader = (reader: symbol, keepLoaded?: boolean): void => {
    if (!historyReaders.delete(reader)) {
      return
    }
    if (keepLoaded) {
      parked = true
      preserveInitialPage = true
      if (isUnused()) {
        enforceParkedReleasedReadOwnerLimit()
      }
      return
    }
    if (isUnused()) {
      trimUnusedHistory(releasedOwnLimit())
    } else if (!getWorkingSnapshot().initialHistoryAutoLoad) {
      trimUnusedHistory()
    }
  }
  owner = {
    retain: () =>
      fwd.onLiveCleanup(
        (c) => c.retain(),
        () => {
          retained++
          let released = false
          return () => {
            if (!released) {
              released = true
              retained--
              deleteIfUnused()
            }
          }
        }
      ),
    // Work in flight takes the owner out of the kept set, so eviction never forgets a live send or admission.
    trackSend: (id) =>
      fwd.onLive(
        () => ({ issue: () => {}, settle: () => {} }),
        (c) => c.trackSend(id),
        () => {
          releaseStaging(true)
          return activity.trackSend(id)
        }
      ),
    watchSends: () =>
      fwd.whenActive(
        () => () => false,
        (c) => c.watchSends(),
        activity.watchSends
      ),
    admit: (intent, valid, effect) =>
      fwd.onLive(
        () => Promise.resolve(),
        (c) => c.admit(intent, valid, effect),
        () => {
          releaseStaging(true)
          return activity.admit(intent, valid, effect)
        }
      ),
    publishCreated: (page) =>
      fwd.whenActiveVoid(
        (c) => c.publishCreated(page),
        () => {
          if (getWorkingSnapshot().state.epoch === null) {
            apply({ type: 'history-page', page })
          }
        }
      ),
    activate: (effects) =>
      fwd.onLiveCleanup(
        (c) => c.activate(effects),
        () => {
          const token = Symbol(sessionId)
          shownAsTranscript ||= effects.showsReplyText === true
          const before = replyTextInterest.shown()
          activations.set(token, effects)
          if (activations.size === 1) {
            startTransport(effects)
          }
          replyTextInterest.noteReaders(before)
          if (activations.size > 1 && before && effects.showsReplyText === true && !disposed) {
            replyTextInterest.notifyRefresh()
          }
          return () => {
            const wasShown = replyTextInterest.shown()
            activations.delete(token)
            // A failed restore returns to the end but leaves its bookmark for the next mount.
            if (effects.showsReplyText && effects.hasReadingPosition) {
              preserveInitialPage = effects.hasReadingPosition()
            }
            replyTextInterest.noteReaders(wasShown)
            if (activations.size === 0) {
              stopTransport()
              deleteIfUnused()
            }
          }
        }
      ),
    resync: () =>
      fwd.whenActiveVoid(
        (c) => c.resync?.(),
        () => {
          const effects = activations.values().next().value
          if (effects) {
            stopTransport()
            startTransport(effects)
          }
        }
      ),
    evict: clearResources,
    dispose: () => {
      disposed = true
      fwd.reset()
      clearResources()
    },
    getSnapshot: () => fwd.replacement()?.getSnapshot() ?? store.getSnapshot(),
    trimHistory: () =>
      fwd.whenActiveVoid(
        (c) => c.trimHistory(),
        () => {
          parked = false
          const current = getWorkingSnapshot()
          if (current.initialHistoryAutoLoad) {
            store.setSnapshot({ ...current, initialHistoryAutoLoad: false })
          }
          trimUnusedHistory()
        }
      ),
    keepPageFrom: (sequence) =>
      fwd.whenActiveVoid(
        (c) => c.keepPageFrom(sequence),
        () => {
          // The page's epoch is the published one, which a staged reset can already be past.
          const { epoch } = store.getSnapshot().state
          leftPage = sequence === null ? null : { epoch, sequence }
        }
      ),
    // Match trimStructuredAgentSessionHistory so shallow chats with child rows never displace deep parked chats.
    isParked: () =>
      parked &&
      hasExcessStructuredAgentSessionHistory(getWorkingSnapshot().state, releasedOwnLimit()),
    trimReleasedHistory: () => {
      if (!disposed) {
        parked = false
        if (isUnused()) {
          trimUnusedHistory(releasedOwnLimit())
        }
      }
    },
    createWarmSnapshot: () => {
      if (disposed || !shownAsTranscript) {
        return null
      }
      const snapshot = getWorkingSnapshot()
      const preferredOwnLimit =
        leftPage !== null && leftPage.epoch === snapshot.state.epoch
          ? ownItemLimitFrom(snapshot.state.items, leftPage.sequence)
          : undefined
      return buildCompactWarmReadSnapshot(
        { ...snapshot, preserveInitialPage },
        undefined,
        preferredOwnLimit
      )
    },
    retainHistory: () =>
      fwd.whenActive(
        () => () => {},
        (c) => c.retainHistory(),
        () => {
          parked = false
          const reader = Symbol('history-reader')
          historyReaders.add(reader)
          return (keepLoaded?: boolean) => releaseHistoryReader(reader, keepLoaded)
        }
      ),
    subscribeCommandsChanged: (listener) =>
      subscribeTo(commandListeners, listener, (c) => c.subscribeCommandsChanged(listener)),
    commandDetails: {
      open: (...args) => (fwd.replacement()?.commandDetails ?? commandCredit.reader).open(...args),
      inspect: (...args) =>
        (fwd.replacement()?.commandDetails ?? commandCredit.reader).inspect(...args)
    },
    loadOlder: (bound) =>
      fwd.whenActive(
        () => Promise.resolve('superseded'),
        (c) => c.loadOlder(bound),
        () => {
          // Explicit history navigation must publish immediately instead of hiding pages behind catch-up staging.
          releaseStaging(true)
          return loadOlderLocal(bound)
        }
      ),
    subscribe: (listener) => subscribeTo(listeners, listener, (c) => c.subscribe(listener))
  }
  return owner
}
