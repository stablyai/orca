import type { AgentProviderSessionMetadata } from '../../../../../../../shared/agent-session/lifecycle/agent-session-resume'
import { agentProviderSessionsEqual } from '../../../../../../../shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  reduceStructuredAgentSession,
  type StructuredAgentSessionAction,
  type StructuredAgentSessionState
} from '../../../../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { StructuredAgentSessionReadSnapshot } from './structured-agent-session-read-owner-contract'

/** Owns the mutable read snapshot and reduction transitions for one structured session read owner. */
export function createStructuredAgentSessionReadSnapshotStore({
  emit,
  observeActivity,
  canTrim,
  onHistoryWindow,
  onSnapshotChanged
}: {
  emit: () => void
  observeActivity: (state: StructuredAgentSessionState) => void
  canTrim: () => boolean
  onHistoryWindow?: () => void
  onSnapshotChanged?: (previous: StructuredAgentSessionReadSnapshot) => void
}) {
  let snapshot: StructuredAgentSessionReadSnapshot = {
    state: EMPTY_STRUCTURED_AGENT_SESSION,
    loadingOlder: false,
    olderHistoryGeneration: 0,
    initialHistoryAutoLoad: true,
    current: false
  }
  const setSnapshot = (next: StructuredAgentSessionReadSnapshot): void => {
    if (next === snapshot) {
      return
    }
    const previous = snapshot
    snapshot = next
    onSnapshotChanged?.(previous)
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
    if (action.type === 'history-window') {
      onHistoryWindow?.()
    }
    // Published even when the frame changed nothing: a caught-up resume is an empty batch.
    const current =
      snapshot.current ||
      (action.type === 'event' &&
        action.event.type !== 'end' &&
        !(action.event.type === 'batch' && action.event.hasNewer))
    const replacesWindow = action.type === 'history-window' || action.type === 'return-to-live'
    if (replacesWindow && (state !== snapshot.state || snapshot.loadingOlder)) {
      // Clear loadingOlder alongside the generation bump so stale in-flight loads never latch paging.
      setSnapshot({
        ...snapshot,
        state,
        current,
        loadingOlder: false,
        olderHistoryGeneration: snapshot.olderHistoryGeneration + 1
      })
      return
    }
    if (state !== snapshot.state || current !== snapshot.current) {
      setSnapshot({ ...snapshot, state, current })
    }
  }
  const markStale = (): void => {
    if (snapshot.current) {
      setSnapshot({ ...snapshot, current: false })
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
    getSnapshot: () => snapshot,
    setSnapshot,
    apply,
    markStale,
    setProviderSession,
    invalidateOlderPages,
    trimUnusedHistory
  }
}
