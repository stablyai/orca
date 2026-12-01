import { createReadOwnerTransport } from './structured-agent-session-read-owner-transport'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { createStructuredReplyTextInterest } from './document-viewer-visibility'
import { createStructuredAgentSessionPRLinkObserver } from './structured-agent-session-pr-link-observer'
import { createReadOwnerCommandCredit } from './structured-agent-session-read-owner-command-credit'

import { createStructuredAgentSessionReadActivity } from './structured-agent-session-read-activity'
import { createStructuredAgentSessionOlderPageLoader } from './structured-agent-session-older-page-loader'
import { createStructuredAgentSessionReadSnapshotStore } from './structured-agent-session-read-snapshot-store'
import { NATIVE_CHAT_INITIAL_LIMIT } from '../../../viewport/history/native-chat-pagination'
import type {
  StructuredAgentSessionReadOwner,
  StructuredAgentSessionReadEffects
} from './structured-agent-session-read-owner-contract'

import {
  adoptStructuredReadOwner,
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
  // Only a chat a transcript showed is worth keeping for a fast reopen; prompt and tool-step readers aren't.
  let shownAsTranscript = false
  const emit = (): void => {
    for (const listener of listeners) {
      listener()
    }
  }
  const anyActivationShowsReplyText = (): boolean =>
    [...activations.values()].some((effects) => effects.showsReplyText === true)
  let transport: ReturnType<typeof createReadOwnerTransport> | null = null
  const store = createStructuredAgentSessionReadSnapshotStore({
    emit,
    observeActivity: (state) => activity.observe(state),
    canTrim: () => !disposed && historyReaders.size === 0,
    onHistoryWindow: () => transport?.cancelReturnToLive(),
    onSnapshotChanged: (previous) => {
      noteReaders(!previous.state.hasNewer && anyActivationShowsReplyText())
    }
  })
  const {
    getSnapshot,
    setSnapshot,
    apply,
    markStale,
    setProviderSession,
    invalidateOlderPages,
    trimUnusedHistory
  } = store
  // Tool-step, prompt, and historically parked readers draw no live reply text, so they take none.
  const replyTextShown = (): boolean =>
    !getSnapshot().state.hasNewer && anyActivationShowsReplyText()
  const { replyText, noteReaders } = createStructuredReplyTextInterest(sessionId, replyTextShown)
  const activity = createStructuredAgentSessionReadActivity(
    () => !disposed,
    () => getSnapshot().state,
    () => deleteIfUnused()
  )
  const observePRLinks = target
    ? createStructuredAgentSessionPRLinkObserver(sessionId, target)
    : () => {}

  const commandCredit = createReadOwnerCommandCredit(markStale)
  const captureGenerationGuard = (): (() => boolean) => {
    const stopped = transport?.captureHistoryReadGuard() ?? (() => true)
    const generation = getSnapshot().olderHistoryGeneration
    return () => stopped() || generation !== getSnapshot().olderHistoryGeneration
  }
  const captureReturnToLiveGuard = (): (() => boolean) => {
    const stopped = captureGenerationGuard()
    return () => stopped() || disposed || historyReaders.size > 0
  }
  const trimHistory = (): void => {
    if (disposed) {
      return
    }
    const current = getSnapshot()
    if (current.initialHistoryAutoLoad) {
      setSnapshot({ ...current, initialHistoryAutoLoad: false })
    }
    if (historyReaders.size === 0 && getSnapshot().state.hasNewer) {
      transport?.returnToLive(captureReturnToLiveGuard())
      return
    }
    trimUnusedHistory()
  }
  transport = createReadOwnerTransport(target, sessionId, {
    getSnapshot,
    getReplyText: () => replyText,
    apply,
    setProviderSession,
    commandListeners,
    observePRLinks,
    commandCredit,
    invalidateOlderPages,
    onLiveEventApplied: (opensSubscription) => {
      if (!disposed && historyReaders.size === 0) {
        transport?.recoverLiveTail(captureReturnToLiveGuard(), opensSubscription)
      }
    }
  })

  let owner: StructuredAgentSessionReadOwner
  let retained = 0
  const isUnused = (): boolean =>
    activations.size + listeners.size + commandListeners.size === 0 &&
    retained === 0 &&
    !activity.retained()
  const deleteIfUnused = (): void => {
    if (isUnused()) {
      const keepWarm =
        !disposed &&
        shownAsTranscript &&
        getSnapshot().state.epoch !== null &&
        !getSnapshot().state.hasNewer
      if (keepWarm) {
        // Kept without a reader: only the initial window, so each kept chat stays small.
        trimUnusedHistory(NATIVE_CHAT_INITIAL_LIMIT)
      }
      forgetStructuredReadOwner(key, owner, keepWarm)
    }
  }
  const subscribeTo = (collection: Set<() => void>, listener: () => void): (() => void) => {
    if (disposed) {
      return () => {}
    }
    adoptStructuredReadOwner(key, owner)
    collection.add(listener)
    return () => {
      collection.delete(listener)
      deleteIfUnused()
    }
  }
  owner = {
    retain: () => {
      adoptStructuredReadOwner(key, owner)
      retained++
      let released = false
      return () => {
        if (!released) {
          released = true
          retained--
          deleteIfUnused()
        }
      }
    },
    // Work in flight takes the owner out of the kept set, so eviction never forgets a live send or admission.
    trackSend: (id) => {
      adoptStructuredReadOwner(key, owner)
      return activity.trackSend(id)
    },
    admit: (intent, valid, effect) => {
      adoptStructuredReadOwner(key, owner)
      return activity.admit(intent, valid, effect)
    },
    publishCreated: (page) => {
      if (getSnapshot().state.epoch === null) {
        apply({ type: 'history-page', page })
      }
    },
    activate: (effects) => {
      if (disposed) {
        return () => {}
      }
      // Remounts and StrictMode re-run setup on an owner whose cleanup just forgot it.
      adoptStructuredReadOwner(key, owner)
      const token = Symbol(sessionId)
      shownAsTranscript ||= effects.showsReplyText === true
      const before = replyTextShown()
      activations.set(token, effects)
      if (activations.size === 1) {
        transport.start(effects)
      }
      noteReaders(before)
      return () => {
        const wasShown = replyTextShown()
        activations.delete(token)
        noteReaders(wasShown)
        if (activations.size === 0) {
          transport.stop()
          deleteIfUnused()
        }
      }
    },
    resync: () => {
      const effects = activations.values().next().value
      if (!effects) {
        return
      }
      transport.stop()
      transport.start(effects)
    },
    dispose: () => {
      disposed = true
      historyReaders.clear()
      activity.dispose()
      activations.clear()
      listeners.clear()
      commandListeners.clear()
      transport.stop()
    },
    getSnapshot,
    trimHistory,
    retainHistory: () => {
      const reader = Symbol('history-reader')
      historyReaders.add(reader)
      transport.cancelReturnToLive()
      return () => {
        if (!historyReaders.delete(reader)) {
          return
        }
        if (isUnused()) {
          if (!getSnapshot().state.hasNewer) {
            // The view went before its last history reader: trim this kept chat to its first page now.
            trimUnusedHistory(NATIVE_CHAT_INITIAL_LIMIT)
          }
        } else if (historyReaders.size === 0 && getSnapshot().state.hasNewer) {
          transport.returnToLive(captureReturnToLiveGuard())
        } else if (!getSnapshot().initialHistoryAutoLoad) {
          trimUnusedHistory()
        }
      }
    },
    subscribeCommandsChanged: (listener) => subscribeTo(commandListeners, listener),
    commandDetails: commandCredit.reader,
    loadOlder: createStructuredAgentSessionOlderPageLoader({
      target,
      sessionId,
      getSnapshot,
      setSnapshot,
      apply,
      captureHistoryReadGuard: captureGenerationGuard
    }),
    subscribe: (listener) => subscribeTo(listeners, listener)
  }
  return owner
}
