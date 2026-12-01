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
  shouldStop: () => boolean
  controller?: AbortController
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
      if (!olderPage.controller) {
        return olderPage.promise.then(() => load(find))
      }
    }
    olderPage?.controller?.abort()
    const guardStopped = captureHistoryReadGuard()
    const controller = find && new AbortController()
    const signal = find && controller && AbortSignal.any([find.signal, controller.signal])
    const shouldStop = (): boolean => guardStopped() || signal?.aborted === true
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
      find: find && signal && { ...find, signal }
    })
    const page: InFlightPage = { controller, shouldStop, promise }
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
