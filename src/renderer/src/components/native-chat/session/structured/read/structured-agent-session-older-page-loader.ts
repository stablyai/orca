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

type InFlightPage = {
  isFind: boolean
  shouldStop: () => boolean
  supersede: () => void
  promise: Promise<NativeChatOlderPageResult>
}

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
  let olderPage: InFlightPage | null = null
  return function load(find) {
    if (!target) {
      return Promise.resolve('superseded')
    }
    if (find?.signal.aborted) {
      return Promise.resolve('superseded')
    }
    if (olderPage && !olderPage.shouldStop()) {
      // Generic scroll-up paging shares one in-flight page; a Find jump supersedes any prior Find immediately.
      if (!find) {
        return olderPage.promise
      }
      if (olderPage.isFind) {
        olderPage.supersede()
      } else {
        return olderPage.promise.then(() => (find.signal.aborted ? 'superseded' : load(find)))
      }
    }
    const guardStopped = captureHistoryReadGuard()
    let superseded = false
    const shouldStop = (): boolean => guardStopped() || superseded || Boolean(find?.signal.aborted)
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
    const page: InFlightPage = {
      isFind: Boolean(find),
      shouldStop,
      supersede: () => {
        superseded = true
      },
      promise
    }
    olderPage = page
    void page.promise.finally(() => {
      if (olderPage !== page) {
        return
      }
      olderPage = null
      if (!guardStopped() && getSnapshot().loadingOlder) {
        setSnapshot({ ...getSnapshot(), loadingOlder: false })
      }
    })
    return page.promise
  }
}
