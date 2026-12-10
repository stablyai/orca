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
  canTrim
}: {
  emit: () => void
  observeActivity: (state: StructuredAgentSessionState) => void
  canTrim: () => boolean
}) {
  let snapshot: StructuredAgentSessionReadSnapshot = {
    state: EMPTY_STRUCTURED_AGENT_SESSION,
    loadingOlder: false,
    olderPages: 0,
    olderHistoryGeneration: 0,
    initialHistoryAutoLoad: true,
    current: false
  }
  const setSnapshot = (next: StructuredAgentSessionReadSnapshot): void => {
    if (next === snapshot) {
      return
    }
    snapshot = next
    emit()
  }
  /** `olderPage`: one the reader paged in, counted in the same snapshot when it added items. */
  const publish = (action: StructuredAgentSessionAction, olderPage: boolean): void => {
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
    const paged = olderPage && state.items.length > snapshot.state.items.length ? 1 : 0
    if (state !== snapshot.state || current !== snapshot.current) {
      setSnapshot({ ...snapshot, state, current, olderPages: (snapshot.olderPages ?? 0) + paged })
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
    apply: (action: StructuredAgentSessionAction): void => publish(action, false),
    /** Applies an older page the reader asked for. */
    applyOlderPage: (action: StructuredAgentSessionAction): void => publish(action, true),
    markStale,
    setProviderSession,
    invalidateOlderPages,
    trimUnusedHistory
  }
}
