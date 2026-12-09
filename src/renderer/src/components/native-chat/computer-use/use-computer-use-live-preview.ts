import { useEffect, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { delayUnlessAborted } from '../../../../../shared/concurrency/abort-aware-delay'
import type {
  ComputerLivePreviewState,
  ComputerLivePreviewTarget
} from '../../../../../shared/computer/computer-live-preview-types'
import {
  INITIAL_COMPUTER_USE_LIVE_PREVIEW_VIEW,
  nextComputerUseLivePreviewView,
  type ComputerUseLivePreviewView
} from './computer-use-live-preview-view'

const TARGET_POLL_MS = 2_000
const LIVE_FRAME_INTERVAL_MS = 250
// Without pixels there is nothing to animate; check back slowly for the window or a new target.
const RETRY_FRAME_INTERVAL_MS = 1_500
// A denied permission check holds the helper for seconds, so ask rarely until it is granted.
const PERMISSION_RETRY_INTERVAL_MS = 10_000
const FRAME_WAIT_NOTICE_MS = 2_500
const FRAME_MAX_EDGE = 960
// The turn's start is read on this machine and the agent's last use on the host; allow for the gap.
const TURN_START_SLACK_MS = 2_000

function readComputerUseLivePreview(
  sessionId: string,
  frame: boolean
): Promise<ComputerLivePreviewState> {
  // Local only: a session id names a chat on its own host, and only this host's screen is here.
  return callRuntimeRpc<ComputerLivePreviewState>(
    { kind: 'local' },
    'computer.livePreview',
    frame ? { sessionId, frame: true, maxEdge: FRAME_MAX_EDGE } : { sessionId },
    { background: true, timeoutMs: 15_000 }
  )
}

/** When to ask for the next frame; null stops asking, since the host can never capture one. */
function nextFrameIntervalMs(answer: ComputerLivePreviewState | null): number | null {
  if (answer?.state === 'live') {
    return LIVE_FRAME_INTERVAL_MS
  }
  if (answer?.state === 'unavailable' && answer.reason === 'unsupported') {
    return null
  }
  if (answer?.state === 'unavailable' && answer.reason === 'permission_denied') {
    return PERMISSION_RETRY_INTERVAL_MS
  }
  return RETRY_FRAME_INTERVAL_MS
}

function sameTarget(
  a: ComputerLivePreviewTarget | null,
  b: ComputerLivePreviewTarget | null
): boolean {
  return (
    a === b ||
    (a !== null &&
      b !== null &&
      a.revision === b.revision &&
      a.appName === b.appName &&
      a.windowTitle === b.windowTitle)
  )
}

/** The window this chat's agent used through computer use during the running turn, null when none,
 *  or undefined until the host first answers. */
export function useComputerUseTurnTarget(args: {
  sessionId: string
  enabled: boolean
  workingStartedAt: number | null | undefined
}): ComputerLivePreviewTarget | null | undefined {
  const { sessionId, enabled, workingStartedAt } = args
  const key = `${sessionId}\0${workingStartedAt ?? ''}`
  const [found, setFound] = useState<{
    key: string
    target: ComputerLivePreviewTarget | null
  } | null>(null)
  useEffect(() => {
    if (!enabled) {
      return
    }
    const stop = new AbortController()
    void (async () => {
      while (!stop.signal.aborted) {
        const answer = await readComputerUseLivePreview(sessionId, false).catch(() => null)
        if (stop.signal.aborted) {
          return
        }
        const target = answer && answer.state !== 'idle' ? answer.target : null
        const turnAgeMs = workingStartedAt
          ? Date.now() - workingStartedAt
          : Number.POSITIVE_INFINITY
        const inTurn = target !== null && target.ageMs <= turnAgeMs + TURN_START_SLACK_MS
        const next = inTurn ? target : null
        // Polls repeat every few seconds; only a different window re-renders.
        setFound((previous) =>
          previous?.key === key && sameTarget(previous.target, next)
            ? previous
            : { key, target: next }
        )
        await delayUnlessAborted(TARGET_POLL_MS, stop.signal)
      }
    })()
    return () => stop.abort()
  }, [enabled, key, sessionId, workingStartedAt])
  if (!enabled) {
    return null
  }
  return found?.key === key ? found.target : undefined
}

/** Fresh frames of the chat's target while `active`; a new `runKey` starts from nothing, so no old frame shows as live. */
export function useComputerUseLiveFrames(args: {
  sessionId: string
  runKey: string
  active: boolean
}): ComputerUseLivePreviewView {
  const { sessionId, runKey, active } = args
  const [state, setState] = useState<{ key: string; view: ComputerUseLivePreviewView } | null>(null)
  useEffect(() => {
    if (!active) {
      return
    }
    const stop = new AbortController()
    const viewOf = (current: typeof state): ComputerUseLivePreviewView =>
      current?.key === runKey ? current.view : INITIAL_COMPUTER_USE_LIVE_PREVIEW_VIEW
    void (async () => {
      while (!stop.signal.aborted) {
        const startedAt = Date.now()
        const answered = new AbortController()
        const waitOver = AbortSignal.any([stop.signal, answered.signal])
        void delayUnlessAborted(FRAME_WAIT_NOTICE_MS, waitOver).then(() => {
          if (!waitOver.aborted) {
            setState((current) => ({ key: runKey, view: { ...viewOf(current), waiting: true } }))
          }
        })
        const answer = await readComputerUseLivePreview(sessionId, true).catch(() => null)
        answered.abort()
        if (stop.signal.aborted) {
          return
        }
        setState((current) => ({
          key: runKey,
          view: nextComputerUseLivePreviewView(viewOf(current), answer)
        }))
        const interval = nextFrameIntervalMs(answer)
        if (interval === null) {
          return
        }
        await delayUnlessAborted(Math.max(0, interval - (Date.now() - startedAt)), stop.signal)
      }
    })()
    return () => stop.abort()
  }, [active, runKey, sessionId])
  return state?.key === runKey ? state.view : INITIAL_COMPUTER_USE_LIVE_PREVIEW_VIEW
}
