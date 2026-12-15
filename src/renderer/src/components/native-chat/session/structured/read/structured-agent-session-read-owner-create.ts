import { createReadOwnerReaders } from './structured-agent-session-read-owner-readers'
import { createReadOwnerTransport } from './structured-agent-session-read-owner-transport'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { withDocumentSavesOnly } from './document-viewer-visibility'
import { createStructuredAgentSessionPRLinkObserver } from './structured-agent-session-pr-link-observer'
import { createReadOwnerCommandCredit } from './structured-agent-session-read-owner-command-credit'

import { createStructuredAgentSessionReadActivity } from './structured-agent-session-read-activity'
import { createStructuredAgentSessionOlderPageLoader } from './structured-agent-session-older-page-loader'
import {
  createReadOwnerStaging,
  createStructuredAgentSessionReadSnapshotStore
} from './structured-agent-session-read-snapshot-store'
import { NATIVE_CHAT_INITIAL_LIMIT } from '../../../viewport/history/native-chat-pagination'
import { hasExcessStructuredAgentSessionHistory } from '../../../../../../../shared/agent-session/view/live-read/structured-agent-session-history-retention'
import type {
  StructuredAgentSessionReadOwner,
  StructuredAgentSessionReadEffects
} from './structured-agent-session-read-owner-contract'
import {
  createStructuredReadOwnerForwarder,
  enforceParkedReleasedReadOwnerLimit,
  forgetStructuredReadOwner
} from './structured-agent-session-read-owner-registry'

export function createReadOwner(
  key: string,
  sessionId: string,
  target: RuntimeClientTarget | null
): StructuredAgentSessionReadOwner {
  const activations = new Map<symbol, StructuredAgentSessionReadEffects>()
  const listeners = new Set<() => void>()
  const commandListeners = new Set<() => void>()
  const historyReaders = new Set<symbol>()
  let disposed = false
  let parked = false
  // Only a chat a transcript showed is worth keeping for a fast reopen; prompt and tool-step readers aren't.
  let shownAsTranscript = false
  const emit = (): void => listeners.forEach((listener) => listener())
  const store = createStructuredAgentSessionReadSnapshotStore({
    emit,
    observeActivity: (state) => activity.observe(state),
    canTrim: () => !disposed && !parked && historyReaders.size === 0
  })
  const { getWorkingSnapshot, trimUnusedHistory } = store
  const { beginStaging, releaseStaging, apply } = createReadOwnerStaging({
    sessionId,
    store,
    flushPending: () => transport.flushPending()
  })
  const activity = createStructuredAgentSessionReadActivity(
    () => !disposed,
    () => getWorkingSnapshot().state,
    () => deleteIfUnused()
  )
  const observePRLinks = target
    ? createStructuredAgentSessionPRLinkObserver(sessionId, target)
    : () => {}

  const commandCredit = createReadOwnerCommandCredit(store.markStale)
  const transport = createReadOwnerTransport(target, sessionId, {
    getSnapshot: getWorkingSnapshot,
    getReplyText: () => replyText,
    apply,
    setProviderSession: store.setProviderSession,
    commandListeners,
    observePRLinks,
    commandCredit,
    invalidateOlderPages: store.invalidateOlderPages
  })
  // Tool-step and prompt readers share the read but draw no reply text, so they take no live text.
  const replyTextListeners = new Set<() => void>()
  const replyTextRefreshListeners = new Set<() => void>()
  const watchSet = (set: Set<() => void>) => (fn: () => void) => {
    set.add(fn)
    return () => set.delete(fn)
  }
  const replyTextShown = (): boolean =>
    [...activations.values()].some((effects) => effects.showsReplyText === true)
  const replyText = withDocumentSavesOnly(sessionId, {
    shown: replyTextShown,
    subscribe: watchSet(replyTextListeners),
    subscribeRefresh: watchSet(replyTextRefreshListeners)
  })
  const noteReaders = (before: boolean): void => {
    if (replyTextShown() !== before) {
      replyTextListeners.forEach((changed) => changed())
    }
  }

  let owner: StructuredAgentSessionReadOwner
  let retained = 0
  const isUnused = (): boolean =>
    activations.size + listeners.size + commandListeners.size + retained === 0 &&
    !activity.retained()
  const deleteIfUnused = (): void => {
    if (isUnused()) {
      const keepWarm = !disposed && shownAsTranscript && getWorkingSnapshot().state.epoch !== null
      if (keepWarm) {
        // Kept without a reader: only the initial window, so each kept chat stays small.
        trimUnusedHistory(NATIVE_CHAT_INITIAL_LIMIT)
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
  const readers = createReadOwnerReaders(activations, (effects) => {
    stopTransport()
    if (effects) {
      startTransport(effects)
    }
  })
  const clearResources = (): void => {
    parked = false
    activity.dispose()
    historyReaders.clear()
    activations.clear()
    listeners.clear()
    commandListeners.clear()
    replyTextListeners.clear()
    replyTextRefreshListeners.clear()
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
          const before = replyTextShown()
          const reader = readers.preferred()
          activations.set(token, effects)
          readers.reconcile(reader)
          noteReaders(before)
          if (activations.size > 1 && before && effects.showsReplyText === true && !disposed) {
            replyTextRefreshListeners.forEach((refresh) => refresh())
          }
          return () => {
            const wasShown = replyTextShown()
            const reader = readers.preferred()
            activations.delete(token)
            readers.reconcile(reader)
            noteReaders(wasShown)
            if (activations.size === 0) {
              deleteIfUnused()
            }
          }
        }
      ),
    resync: () => fwd.whenActiveVoid((c) => c.resync?.(), readers.resync),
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
    // Match trimStructuredAgentSessionHistory so shallow chats with child rows never displace deep parked chats.
    isParked: () =>
      parked &&
      hasExcessStructuredAgentSessionHistory(getWorkingSnapshot().state, NATIVE_CHAT_INITIAL_LIMIT),
    trimReleasedHistory: () => {
      if (!disposed) {
        parked = false
        if (isUnused()) {
          trimUnusedHistory(NATIVE_CHAT_INITIAL_LIMIT)
        }
      }
    },
    retainHistory: () =>
      fwd.whenActive(
        () => () => {},
        (c) => c.retainHistory(),
        () => {
          parked = false
          const reader = Symbol('history-reader')
          historyReaders.add(reader)
          return (keepLoaded?: boolean) => {
            if (!historyReaders.delete(reader)) {
              return
            }
            if (keepLoaded) {
              parked = true
              if (isUnused()) {
                enforceParkedReleasedReadOwnerLimit()
              }
            } else if (isUnused()) {
              trimUnusedHistory(NATIVE_CHAT_INITIAL_LIMIT)
            } else if (!getWorkingSnapshot().initialHistoryAutoLoad) {
              trimUnusedHistory()
            }
          }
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
        () => loadOlderLocal(bound)
      ),
    subscribe: (listener) => subscribeTo(listeners, listener, (c) => c.subscribe(listener))
  }
  return owner
}
