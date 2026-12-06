import { useCallback, useEffect, useState } from 'react'
import type { AgentSessionMcpAppView } from '../../../../../src/shared/mcp-apps/mcp-app-view-record'
import { readMobileNativeChatMcpAppView } from './mobile-native-chat-mcp-app-view-read'
import type { MobileNativeChatMcpAppViewSource } from './mobile-native-chat-mcp-app-view-source'

export type MobileNativeChatMcpAppViewState =
  | { kind: 'loading' }
  /** `settled`: the call ended and its record was read since, so no result is still to come. */
  | { kind: 'ready'; view: AgentSessionMcpAppView; settled: boolean }
  | { kind: 'failed'; error: string }

/** Automatic re-asks after a read that got no answer; the reader's tap starts a fresh round. */
const AUTO_RETRY_DELAYS_MS = [1_500, 5_000] as const

/**
 * The view of one tool call, read when its card is drawn and again when the call ends, which is
 * when its result reaches the host's record; the document shown stays the same one.
 */
export function useMobileNativeChatMcpAppView(
  source: MobileNativeChatMcpAppViewSource,
  callId: string,
  ended: boolean
): { state: MobileNativeChatMcpAppViewState; retry: () => void } {
  const [state, setState] = useState<MobileNativeChatMcpAppViewState>({ kind: 'loading' })
  // `round` is a reader's retry; `retriesUsed` counts automatic re-asks within it.
  const [request, setRequest] = useState({ round: 0, retriesUsed: 0 })
  const [retryInMs, setRetryInMs] = useState<number | null>(null)

  useEffect(() => {
    let disposed = false
    void readMobileNativeChatMcpAppView(source, callId).then((read) => {
      if (disposed) {
        return
      }
      if (read.kind === 'ready') {
        const { view } = read
        const hasOutcome = view.result !== null || view.cancelled === true || view.resultTooLarge
        setState({ kind: 'ready', view, settled: ended || hasOutcome === true })
        return
      }
      const delay =
        read.kind === 'unreachable' ? AUTO_RETRY_DELAYS_MS[request.retriesUsed] : undefined
      if (delay !== undefined) {
        setRetryInMs(delay)
        return
      }
      const error = read.kind === 'refused' ? read.error : 'unavailable'
      // A host that does not answer leaves a view on screen; one that refuses it takes it down.
      setState((current) =>
        current.kind === 'ready' && read.kind === 'unreachable'
          ? current
          : { kind: 'failed', error }
      )
    })
    return () => {
      disposed = true
    }
  }, [source, callId, ended, request])

  useEffect(() => {
    if (retryInMs === null) {
      return
    }
    const timer = setTimeout(() => {
      setRetryInMs(null)
      setRequest((current) => ({ ...current, retriesUsed: current.retriesUsed + 1 }))
    }, retryInMs)
    return () => clearTimeout(timer)
  }, [retryInMs])

  const retry = useCallback(() => {
    setState((current) => (current.kind === 'failed' ? { kind: 'loading' } : current))
    setRetryInMs(null)
    setRequest((current) => ({ round: current.round + 1, retriesUsed: 0 }))
  }, [])

  return { state, retry }
}
