import { useLayoutEffect, useMemo, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { delayUnlessAborted } from '../../../../../shared/concurrency/abort-aware-delay'
import {
  COMPUTER_PREVIEW_CLICK_MS,
  type ComputerLivePreviewScope,
  type ComputerLivePreviewState,
  type ComputerLivePreviewTarget
} from '../../../../../shared/computer/computer-use-runtime-types'

const TARGET_POLL_MS = 2_000
const LIVE_FRAME_MS = 300
const RETRY_FRAME_MS = 1_500
const PERMISSION_RETRY_MS = 10_000
const LATE_FRAME_MS = 2_500
// Turn start is measured on this machine and last use on the host.
const TURN_START_SLACK_MS = 2_000

type Poll = {
  target: ComputerLivePreviewTarget | null
  answer: ComputerLivePreviewState | null
  late: boolean
}

function nextPollMs(answer: ComputerLivePreviewState | null, frames: boolean): number | null {
  if (!frames || answer?.state === 'live') {
    return frames ? LIVE_FRAME_MS : TARGET_POLL_MS
  }
  if (answer?.state === 'unavailable' && answer.reason === 'unsupported') {
    return null
  }
  return answer?.state === 'unavailable' && answer.reason === 'permission_denied'
    ? PERMISSION_RETRY_MS
    : RETRY_FRAME_MS
}

export function useComputerUseLivePreview(
  sessionId: string,
  polling: boolean,
  selection: ComputerLivePreviewScope | null,
  workingStartedAt: number | null | undefined
): Poll {
  const run = useMemo(
    () => ({ sessionId, polling, selection, workingStartedAt }),
    [sessionId, polling, selection, workingStartedAt]
  )
  const [poll, setPoll] = useState<Poll & { run: typeof run }>({
    run,
    target: null,
    answer: null,
    late: false
  })
  if (poll.run !== run) {
    const sameTurn =
      poll.run.sessionId === sessionId &&
      (poll.run.workingStartedAt === workingStartedAt || (!polling && workingStartedAt == null))
    // Only retirement may keep pixels, and only under their original selection.
    setPoll({
      run,
      target: sameTurn ? poll.target : null,
      answer: sameTurn && !polling && selection === poll.run.selection ? poll.answer : null,
      late: false
    })
  }
  const scope = poll.target ? selection : null
  useLayoutEffect(() => {
    if (!polling) {
      return
    }
    const stop = new AbortController()
    const watchingSince = Date.now()
    void (async () => {
      while (!stop.signal.aborted) {
        const started = Date.now()
        const request = callRuntimeRpc<ComputerLivePreviewState>(
          { kind: 'local' },
          'computer.livePreview',
          scope ? { sessionId, frame: true, scope } : { sessionId },
          { background: true, timeoutMs: 15_000 }
        ).catch(() => null)
        const late = await Promise.race([
          request.then(() => false),
          delayUnlessAborted(LATE_FRAME_MS, stop.signal).then(() => scope !== null)
        ])
        if (late && !stop.signal.aborted) {
          setPoll((current) => (current.run === run ? { ...current, late: true } : current))
        }
        let answer = await request
        if (stop.signal.aborted) {
          return
        }
        if (answer?.state === 'live' && answer.frame?.click) {
          const at = answer.frame.click.at
          const now = Date.now()
          if (!(at > watchingSince && at <= now && now - at < COMPUTER_PREVIEW_CLICK_MS)) {
            answer = { ...answer, frame: { ...answer.frame, click: undefined } }
          }
        }
        const turnAgeMs = workingStartedAt ? Date.now() - workingStartedAt : Infinity
        const target =
          answer &&
          answer.state !== 'idle' &&
          answer.target.ageMs <= turnAgeMs + TURN_START_SLACK_MS
            ? answer.target
            : null
        setPoll((current) => {
          if (
            current.run !== run ||
            (!scope &&
              current.target?.revision === target?.revision &&
              current.target?.appName === target?.appName &&
              current.target?.windowTitle === target?.windowTitle)
          ) {
            return current
          }
          return { run, target, answer: scope && target ? answer : null, late: false }
        })
        const wait = nextPollMs(answer, scope !== null)
        if (wait === null) {
          return
        }
        await delayUnlessAborted(Math.max(0, wait - (Date.now() - started)), stop.signal)
      }
    })()
    return () => stop.abort()
  }, [polling, run, scope, sessionId, workingStartedAt])
  return poll
}
