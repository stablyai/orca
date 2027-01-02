import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import {
  oldestStructuredAgentSessionCursor,
  type StructuredAgentSessionAction
} from '#shared/agent-session/view/live-read/structured-agent-session-reducer'
import type {
  StructuredAgentSessionLoadOlder,
  StructuredAgentSessionReadSnapshot
} from './structured-agent-session-read-owner-contract'
import type { NativeChatOlderPageResult } from './native-chat-pagination'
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
}): StructuredAgentSessionLoadOlder {
  let olderPage: {
    guard: () => boolean
    hasUnguarded: boolean
    callerStops: (() => boolean)[]
    canceled: boolean
    promise: Promise<NativeChatOlderPageResult>
  } | null = null
  return (bound) => {
    if (
      !target ||
      (bound?.generation !== undefined && bound.generation !== getSnapshot().olderHistoryGeneration)
    ) {
      return Promise.resolve('superseded')
    }
    const callerStop = bound?.shouldStop
    // Share concurrent page requests so another caller’s refusal cannot look like exhaustion.
    if (olderPage && !olderPage.guard() && !olderPage.canceled) {
      if (callerStop) {
        olderPage.callerStops.push(callerStop)
      } else {
        olderPage.hasUnguarded = true
      }
      return olderPage.promise
    }
    const guard = captureHistoryReadGuard()
    if (guard() || callerStop?.()) {
      return Promise.resolve('superseded')
    }
    if (!oldestStructuredAgentSessionCursor(getSnapshot().state) || !getSnapshot().state.hasOlder) {
      return Promise.resolve('exhausted')
    }
    setSnapshot({ ...getSnapshot(), loadingOlder: true })
    const page = {
      guard,
      hasUnguarded: !callerStop,
      callerStops: callerStop ? [callerStop] : [],
      canceled: false,
      promise: Promise.resolve<NativeChatOlderPageResult>('unchanged')
    }
    const shouldStop = (): boolean => {
      const stopped = guard() || (!page.hasUnguarded && page.callerStops.every((stop) => stop()))
      if (stopped) {
        page.canceled = true
      }
      return stopped
    }
    const promise = readStructuredAgentSessionOlderPage({
      target,
      sessionId,
      fromSequence: bound?.fromSequence,
      getState: () => getSnapshot().state,
      apply,
      shouldStop
    })
    page.promise = promise
    olderPage = page
    void page.promise.finally(() => {
      if (olderPage !== page) {
        return
      }
      olderPage = null
      // Cleared even when superseded: a replaced window must not keep this page's flag.
      if (getSnapshot().loadingOlder) {
        setSnapshot({ ...getSnapshot(), loadingOlder: false })
      }
    })
    return page.promise
  }
}
