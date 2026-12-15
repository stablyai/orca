import { createReadOwnerTransport } from './structured-agent-session-read-owner-transport'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { markDocumentHeldDrawn, withDocumentSavesOnly } from './document-viewer-visibility'
import { STRUCTURED_AGENT_SESSION_CLIENT_COALESCE_MS } from '../../../../../../../shared/agent-session/view/live-read/structured-agent-session-coalescer'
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

const CATCHUP_STAGE_CAP_MS = 1000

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
  const emit = (): void => {
    for (const listener of listeners) {
      listener()
    }
  }
  const store = createStructuredAgentSessionReadSnapshotStore({
    emit,
    observeActivity: (state) => activity.observe(state),
    canTrim: () => !disposed && !parked && historyReaders.size === 0
  })
  const {
    getSnapshot,
    getWorkingSnapshot,
    setSnapshot,
    apply: applyToStore,
    beginStaging: beginStoreStaging,
    isStaging,
    release: releaseStore,
    markStale,
    setProviderSession,
    invalidateOlderPages,
    trimUnusedHistory
  } = store
  let stageTimer: ReturnType<typeof setTimeout> | null = null
  let stageCurrentSeen = false
  let stageDeadline = 0
  const clearStageTimer = (): void => {
    if (stageTimer !== null) {
      clearTimeout(stageTimer)
      stageTimer = null
    }
  }
  const releaseStaging = (markHeldDrawn = true): void => {
    clearStageTimer()
    if (markHeldDrawn && isStaging()) {
      // Flush coalesced live-tail frames into this staged commit; keep stageCurrentSeen set so apply() cannot re-arm stageTimer.
      stageCurrentSeen = true
      transport.flushPending()
      clearStageTimer()
    }
    stageCurrentSeen = false
    stageDeadline = 0
    releaseStore(markHeldDrawn ? () => markDocumentHeldDrawn(sessionId) : undefined)
  }
  const beginStaging = (): void => {
    clearStageTimer()
    stageCurrentSeen = false
    stageDeadline = Date.now() + CATCHUP_STAGE_CAP_MS
    beginStoreStaging()
    stageTimer = setTimeout(() => {
      stageTimer = null
      releaseStaging(true)
    }, CATCHUP_STAGE_CAP_MS)
  }
  const apply: typeof applyToStore = (action) => {
    applyToStore(action)
    if (isStaging() && !stageCurrentSeen && getWorkingSnapshot().current) {
      stageCurrentSeen = true
      clearStageTimer()
      const remaining = Math.min(
        STRUCTURED_AGENT_SESSION_CLIENT_COALESCE_MS,
        Math.max(0, stageDeadline - Date.now())
      )
      if (remaining === 0) {
        releaseStaging(true)
      } else {
        stageTimer = setTimeout(() => {
          stageTimer = null
          releaseStaging(true)
        }, remaining)
      }
    }
  }
  const activity = createStructuredAgentSessionReadActivity(
    () => !disposed,
    () => getWorkingSnapshot().state,
    () => deleteIfUnused()
  )
  const observePRLinks = target
    ? createStructuredAgentSessionPRLinkObserver(sessionId, target)
    : () => {}

  const commandCredit = createReadOwnerCommandCredit(markStale)
  const trimHistory = (): void => {
    if (disposed) {
      return
    }
    parked = false
    const current = getWorkingSnapshot()
    if (current.initialHistoryAutoLoad) {
      setSnapshot({ ...current, initialHistoryAutoLoad: false })
    }
    trimUnusedHistory()
  }
  const transport = createReadOwnerTransport(target, sessionId, {
    getSnapshot: getWorkingSnapshot,
    getReplyText: () => replyText,
    apply,
    setProviderSession,
    commandListeners,
    observePRLinks,
    commandCredit,
    invalidateOlderPages
  })
  const preferredReader = (): StructuredAgentSessionReadEffects | undefined =>
    [...activations.values()].find((effects) => effects.showsPromptSuggestions !== false) ??
    activations.values().next().value
  const restartRead = (effects?: StructuredAgentSessionReadEffects): void => {
    transport.stop()
    releaseStaging(false)
    if (effects) {
      if (getWorkingSnapshot().state.epoch !== null) {
        beginStaging()
      }
      transport.start(effects)
    }
  }
  const reconcileReader = (before: StructuredAgentSessionReadEffects | undefined): void => {
    const after = preferredReader()
    if (!before || !after || before.showsPromptSuggestions !== after.showsPromptSuggestions) {
      restartRead(after)
    }
  }
  // Tool-step and prompt readers share the read but draw no reply text, so they take no live text.
  const replyTextListeners = new Set<() => void>()
  const replyTextShown = (): boolean =>
    [...activations.values()].some((effects) => effects.showsReplyText === true)
  const replyText = withDocumentSavesOnly(sessionId, {
    shown: replyTextShown,
    subscribe: (changed: () => void) => {
      replyTextListeners.add(changed)
      return () => replyTextListeners.delete(changed)
    }
  })
  const noteReaders = (before: boolean): void => {
    if (replyTextShown() !== before) {
      replyTextListeners.forEach((changed) => changed())
    }
  }

  let owner: StructuredAgentSessionReadOwner
  let retained = 0
  const isUnused = (): boolean =>
    activations.size + listeners.size + commandListeners.size === 0 &&
    retained === 0 &&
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
      releaseStaging(true)
      return activity.trackSend(id)
    },
    admit: (intent, valid, effect) => {
      adoptStructuredReadOwner(key, owner)
      releaseStaging(true)
      return activity.admit(intent, valid, effect)
    },
    publishCreated: (page) => {
      if (getWorkingSnapshot().state.epoch === null) {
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
      const reader = preferredReader()
      activations.set(token, effects)
      reconcileReader(reader)
      noteReaders(before)
      return () => {
        const wasShown = replyTextShown()
        const previousReader = preferredReader()
        activations.delete(token)
        reconcileReader(previousReader)
        noteReaders(wasShown)
        if (activations.size === 0) {
          deleteIfUnused()
        }
      }
    },
    resync: () => {
      const effects = preferredReader()
      if (!effects) {
        return
      }
      restartRead(effects)
    },
    dispose: () => {
      disposed = true
      historyReaders.clear()
      activity.dispose()
      activations.clear()
      listeners.clear()
      commandListeners.clear()
      transport.stop()
      releaseStaging(false)
    },
    getSnapshot,
    trimHistory,
    retainHistory: () => {
      parked = false
      const reader = Symbol('history-reader')
      historyReaders.add(reader)
      return (keepLoaded?: boolean) => {
        if (!historyReaders.delete(reader)) {
          return
        }
        if (keepLoaded) {
          parked = true
          return
        }
        if (isUnused()) {
          // The view went before its last history reader: trim this kept chat to its first page now.
          trimUnusedHistory(NATIVE_CHAT_INITIAL_LIMIT)
        } else if (!getWorkingSnapshot().initialHistoryAutoLoad) {
          trimUnusedHistory()
        }
      }
    },
    subscribeCommandsChanged: (listener) => subscribeTo(commandListeners, listener),
    commandDetails: commandCredit.reader,
    loadOlder: createStructuredAgentSessionOlderPageLoader({
      target,
      sessionId,
      getSnapshot: getWorkingSnapshot,
      setSnapshot,
      apply,
      captureHistoryReadGuard: () => {
        const stopped = transport.captureHistoryReadGuard()
        const generation = getWorkingSnapshot().olderHistoryGeneration
        return () => stopped() || generation !== getWorkingSnapshot().olderHistoryGeneration
      }
    }),
    subscribe: (listener) => subscribeTo(listeners, listener)
  }
  return owner
}
