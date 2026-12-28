import { STRUCTURED_AGENT_SESSION_CLIENT_COALESCE_MS } from '../../../../../shared/agent-session/view/live-read/structured-agent-session-coalescer'
import { runChatReadListener } from './chat-read-listener-guard'
import { markDocumentHeldDrawn } from './document-viewer-visibility'
import type { AgentProviderSessionMetadata } from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import { agentProviderSessionsEqual } from '../../../../../shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  reduceStructuredAgentSession,
  type StructuredAgentSessionAction,
  type StructuredAgentSessionState
} from '../../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { StructuredAgentSessionReadSnapshot } from './structured-agent-session-read-owner-contract'

/** Owns the mutable read snapshot and reduction transitions for one structured session read owner. */
export function createStructuredAgentSessionReadSnapshotStore({
  emit,
  observeActivity,
  canTrim,
  initialSnapshot
}: {
  emit: () => void
  observeActivity: (state: StructuredAgentSessionState) => void
  canTrim: () => boolean
  initialSnapshot?: StructuredAgentSessionReadSnapshot
}) {
  let snapshot: StructuredAgentSessionReadSnapshot = initialSnapshot ?? {
    state: EMPTY_STRUCTURED_AGENT_SESSION,
    loadingOlder: false,
    olderHistoryGeneration: 0,
    initialHistoryAutoLoad: true,
    current: false
  }
  let published = snapshot
  let staging = false
  const setSnapshot = (next: StructuredAgentSessionReadSnapshot): void => {
    if (next === snapshot) {
      return
    }
    snapshot = next
    if (!staging) {
      published = next
      emit()
    }
  }
  const beginStaging = (): void => {
    staging = true
  }
  const release = (onStatePublish?: () => void): void => {
    if (!staging) {
      return
    }
    staging = false
    if (published === snapshot) {
      return
    }
    const stateChanged = published.state !== snapshot.state
    published = snapshot
    if (stateChanged) {
      onStatePublish?.()
    }
    emit()
  }
  const apply = (action: StructuredAgentSessionAction): void => {
    const state = reduceStructuredAgentSession(snapshot.state, action, Date.now())
    if (
      state.submissions !== snapshot.state.submissions ||
      state.queuedMessages !== snapshot.state.queuedMessages
    ) {
      observeActivity(state)
    }
    // Published even when the frame changed nothing: a caught-up resume is an empty batch.
    const current =
      snapshot.current ||
      (action.type === 'event' &&
        action.event.type !== 'end' &&
        !(action.event.type === 'batch' && action.event.hasNewer))
    if (state !== snapshot.state || current !== snapshot.current) {
      setSnapshot({
        ...snapshot,
        state,
        current,
        catchUpFailed: snapshot.catchUpFailed && !current
      })
    }
  }
  const markStale = (contactLost: boolean): void => {
    const catchUpFailed = contactLost && !snapshot.current
    if (snapshot.current || catchUpFailed !== (snapshot.catchUpFailed ?? false)) {
      setSnapshot({ ...snapshot, current: false, catchUpFailed })
    }
  }
  const setProviderSession = (providerSession: AgentProviderSessionMetadata | undefined): void => {
    if (!agentProviderSessionsEqual(undefined, snapshot.providerSession, providerSession)) {
      setSnapshot({ ...snapshot, providerSession })
    }
  }
  const invalidateOlderPages = (): void => {
    setSnapshot({
      ...snapshot,
      loadingOlder: false,
      olderHistoryGeneration: snapshot.olderHistoryGeneration + 1
    })
  }
  const trimUnusedHistory = (ownLimit?: number): void => {
    if (!canTrim()) {
      return
    }
    const state = reduceStructuredAgentSession(snapshot.state, { type: 'trim-history', ownLimit })
    if (state === snapshot.state && !snapshot.loadingOlder) {
      return
    }
    if (state.submissions !== snapshot.state.submissions) {
      observeActivity(state)
    }
    setSnapshot({
      ...snapshot,
      state,
      loadingOlder: false,
      olderHistoryGeneration: snapshot.olderHistoryGeneration + 1
    })
  }
  return {
    getSnapshot: () => published,
    getWorkingSnapshot: () => snapshot,
    setSnapshot,
    apply,
    beginStaging,
    isStaging: () => staging,
    release,
    markStale,
    setProviderSession,
    invalidateOlderPages,
    trimUnusedHistory
  }
}

const CATCHUP_STAGE_CAP_MS = 1000

export function createReadOwnerStaging({
  sessionId,
  store,
  flushPending
}: {
  sessionId: string
  store: ReturnType<typeof createStructuredAgentSessionReadSnapshotStore>
  flushPending: () => void
}) {
  let stageTimer: ReturnType<typeof setTimeout> | null = null
  let stageCurrentSeen = false
  let stageDeadline = 0
  let stageRun = 0
  let stagePendingWaits = 0
  const clearStageTimer = (): void => {
    if (stageTimer !== null) {
      clearTimeout(stageTimer)
      stageTimer = null
    }
  }
  const releaseStaging = (markHeldDrawn = true): void => {
    clearStageTimer()
    stageRun++
    stagePendingWaits = 0
    if (markHeldDrawn && store.isStaging()) {
      // Flush coalesced live-tail frames into this staged commit; keep stageCurrentSeen set so apply() cannot re-arm stageTimer.
      stageCurrentSeen = true
      // The hold must end even when a held frame cannot be read.
      runChatReadListener('held-frames', flushPending)
      clearStageTimer()
    }
    stageCurrentSeen = false
    stageDeadline = 0
    store.release(markHeldDrawn ? () => markDocumentHeldDrawn(sessionId) : undefined)
  }
  const armStageTimer = (delayMs: number): void => {
    clearStageTimer()
    stageTimer = setTimeout(() => {
      stageTimer = null
      releaseStaging(true)
    }, delayMs)
  }
  const beginStaging = (): void => {
    stageRun++
    stagePendingWaits = 0
    stageCurrentSeen = false
    stageDeadline = Date.now() + CATCHUP_STAGE_CAP_MS
    store.beginStaging()
    armStageTimer(CATCHUP_STAGE_CAP_MS)
  }
  const armCurrentRelease = (): void => {
    if (
      store.isStaging() &&
      !stageCurrentSeen &&
      stagePendingWaits === 0 &&
      store.getWorkingSnapshot().current
    ) {
      stageCurrentSeen = true
      const remaining = Math.min(
        STRUCTURED_AGENT_SESSION_CLIENT_COALESCE_MS,
        Math.max(0, stageDeadline - Date.now())
      )
      if (remaining === 0) {
        releaseStaging(true)
      } else {
        armStageTimer(remaining)
      }
    }
  }
  const apply: typeof store.apply = (action) => {
    store.apply(action)
    if (store.isStaging() && action.type === 'older-page') {
      releaseStaging(true)
      return
    }
    armCurrentRelease()
  }
  const waitForStaging = (ready: Promise<void> | null): void => {
    if (!ready || !store.isStaging()) {
      return
    }
    const run = stageRun
    stagePendingWaits++
    if (stageCurrentSeen) {
      stageCurrentSeen = false
      const remainingCap = Math.max(0, stageDeadline - Date.now())
      if (remainingCap === 0) {
        releaseStaging(true)
        return
      }
      armStageTimer(remainingCap)
    }
    void ready.finally(() => {
      if (run === stageRun && store.isStaging()) {
        stagePendingWaits--
        armCurrentRelease()
      }
    })
  }
  return { beginStaging, releaseStaging, apply, waitForStaging }
}
