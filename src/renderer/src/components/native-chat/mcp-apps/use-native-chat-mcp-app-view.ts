import { useCallback, useEffect, useState } from 'react'
import type { AgentSessionMcpAppView } from '../../../../../shared/mcp-apps/mcp-app-view-record'
import {
  hasKeptNativeChatMcpAppView,
  readNativeChatMcpAppView,
  type NativeChatMcpAppViewFailure,
  type NativeChatMcpAppViewIdentity
} from './native-chat-mcp-app-view-read-client'

export type NativeChatMcpAppViewState =
  | { status: 'loading' }
  /** `settled`: the call ended and its record was read since, so no result is still to come. */
  | { status: 'ready'; view: AgentSessionMcpAppView; settled: boolean }
  | { status: 'failed'; reason: NativeChatMcpAppViewFailure }

/** Waits before each retry of a read whose host did not answer; bounded, then the failure shows. */
const CONTACT_RETRY_DELAYS_MS = [1_500, 4_000, 10_000] as const

function waitFor(ms: number, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(!signal.aborted), ms)
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        resolve(false)
      },
      { once: true }
    )
  })
}

function hasOutcome(view: AgentSessionMcpAppView): boolean {
  return view.result !== null || view.cancelled === true || view.resultTooLarge === true
}

async function load(
  identity: NativeChatMcpAppViewIdentity,
  ended: boolean,
  signal: AbortSignal,
  setState: (update: (shown: NativeChatMcpAppViewState) => NativeChatMcpAppViewState) => void
): Promise<void> {
  for (let retry = 0; ; retry += 1) {
    // Once the call ended its record holds the result, which a read begun earlier may predate.
    const outcome = await readNativeChatMcpAppView(identity, { fresh: ended })
    if (signal.aborted) {
      return
    }
    if (outcome.ok) {
      const { view } = outcome
      setState(() => ({ status: 'ready', view, settled: ended || hasOutcome(view) }))
      return
    }
    const delay = CONTACT_RETRY_DELAYS_MS[retry]
    if (outcome.reason !== 'unavailable' || delay === undefined) {
      const { reason } = outcome
      // Why keep a shown view on `unavailable`: losing contact says nothing about the view.
      setState((shown) =>
        shown.status === 'ready' && reason === 'unavailable' ? shown : { status: 'failed', reason }
      )
      return
    }
    if (!(await waitFor(delay, signal))) {
      return
    }
  }
}

/**
 * The view of one tool call. It is read when `enabled`, and again when the call ends, which is
 * when its result reaches the host's record; the document shown stays the same one.
 */
export function useNativeChatMcpAppView(
  identity: NativeChatMcpAppViewIdentity,
  enabled: boolean,
  ended: boolean
): { state: NativeChatMcpAppViewState; retry: () => void; wasKept: boolean } {
  const { sessionId, callId } = identity
  const environmentId =
    identity.target.kind === 'environment' ? identity.target.environmentId : null
  const [state, setState] = useState<NativeChatMcpAppViewState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [wasKept] = useState(() => hasKeptNativeChatMcpAppView(identity))

  useEffect(() => {
    if (!enabled) {
      return
    }
    const abort = new AbortController()
    void load(
      {
        target: environmentId === null ? { kind: 'local' } : { kind: 'environment', environmentId },
        sessionId,
        callId
      },
      ended,
      abort.signal,
      setState
    )
    return () => abort.abort()
  }, [attempt, callId, enabled, ended, environmentId, sessionId])

  const retry = useCallback(() => {
    setState({ status: 'loading' })
    setAttempt((count) => count + 1)
  }, [])
  return { state, retry, wasKept }
}
