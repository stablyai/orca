import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  oldestStructuredAgentSessionCursor,
  type StructuredAgentSessionAction
} from '../../../../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { StructuredAgentSessionReadSnapshot } from './structured-agent-session-read-owner-contract'
import type {
  LoadNativeChatOlderHistory,
  NativeChatOlderPageResult
} from '../../../viewport/history/native-chat-pagination'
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
}): LoadNativeChatOlderHistory {
  let olderPage: { shouldStop: () => boolean; promise: Promise<NativeChatOlderPageResult> } | null =
    null
  return function load(find) {
    if (!target) {
      return Promise.resolve('superseded')
    }
    // Share concurrent page requests so another caller’s refusal cannot look like exhaustion.
    if (olderPage && !olderPage.shouldStop()) {
      return find
        ? olderPage.promise.then(() => (find.signal.aborted ? 'superseded' : load(find)))
        : olderPage.promise
    }
    const shouldStop = captureHistoryReadGuard()
    if (shouldStop()) {
      return Promise.resolve('superseded')
    }
    const currentState = getSnapshot().state
    if (
      find
        ? !currentState.epoch || (!currentState.hasOlder && !currentState.hasNewer)
        : !oldestStructuredAgentSessionCursor(currentState) || !currentState.hasOlder
    ) {
      return Promise.resolve('exhausted')
    }
    setSnapshot({ ...getSnapshot(), loadingOlder: true })
    const promise = readStructuredAgentSessionOlderPage({
      target,
      sessionId,
      getState: () => getSnapshot().state,
      apply,
      shouldStop,
      find
    })
    const page = { shouldStop, promise }
    olderPage = page
    void page.promise.finally(() => {
      if (olderPage !== page) {
        return
      }
      olderPage = null
      if (!shouldStop()) {
        if (getSnapshot().loadingOlder) {
          setSnapshot({ ...getSnapshot(), loadingOlder: false })
        }
      }
    })
    return page.promise
  }
}
