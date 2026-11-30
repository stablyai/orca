import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  oldestStructuredAgentSessionCursor,
  type StructuredAgentSessionAction
} from '../../../../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { AgentJournalCursor } from '../../../../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { StructuredAgentSessionReadSnapshot } from './structured-agent-session-read-owner-contract'
import type { NativeChatOlderPageResult } from '../../../viewport/history/native-chat-pagination'
import { readStructuredAgentSessionOlderPage } from './structured-agent-session-older-page-read'

export function createStructuredAgentSessionOlderPageLoader({
  target,
  sessionId,
  getSnapshot,
  setSnapshot,
  apply,
  captureHistoryReadGuard
}: {
  target: RuntimeClientTarget | null
  sessionId: string
  getSnapshot: () => StructuredAgentSessionReadSnapshot
  setSnapshot: (next: StructuredAgentSessionReadSnapshot) => void
  apply: (action: StructuredAgentSessionAction) => void
  captureHistoryReadGuard: () => () => boolean
}): () => Promise<NativeChatOlderPageResult> {
  let olderPage: { shouldStop: () => boolean; promise: Promise<NativeChatOlderPageResult> } | null =
    null
  return () => {
    if (!target) {
      return Promise.resolve('superseded')
    }
    // Share concurrent page requests so another caller’s refusal cannot look like exhaustion.
    if (olderPage && !olderPage.shouldStop()) {
      return olderPage.promise
    }
    const shouldStop = captureHistoryReadGuard()
    if (shouldStop()) {
      return Promise.resolve('superseded')
    }
    const snapshot = getSnapshot()
    if (!snapshot.state.hasOlder) {
      return Promise.resolve('exhausted')
    }
    const generation = snapshot.olderHistoryGeneration
    if (!oldestStructuredAgentSessionCursor(snapshot.state)) {
      setSnapshot({ ...snapshot, stoppedOlderPage: { cursor: null, generation } })
      return Promise.resolve('exhausted')
    }
    let cursor: AgentJournalCursor | null = null
    setSnapshot({ ...snapshot, loadingOlder: true })
    const promise = readStructuredAgentSessionOlderPage({
      target,
      sessionId,
      getState: () => getSnapshot().state,
      apply,
      shouldStop,
      onReadCursor: (requested) => {
        cursor = requested
      }
    })
    const page = { shouldStop, promise }
    olderPage = page
    void page.promise.then((result) => {
      if (olderPage !== page) {
        return
      }
      olderPage = null
      if (!shouldStop()) {
        setSnapshot({
          ...getSnapshot(),
          loadingOlder: false,
          stoppedOlderPage:
            result === 'failed' || result === 'unchanged' || result === 'exhausted'
              ? { cursor, generation }
              : undefined
        })
      }
    })
    return page.promise
  }
}
