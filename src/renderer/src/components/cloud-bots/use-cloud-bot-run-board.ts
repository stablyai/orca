// A run's swarm board, live: one long poll on the board version at a time, until the run settles.
// A failed poll keeps the last board on screen and backs off. A denial (a private run's 404, a lost
// `inspect`) clears it and ends the loop. Reads are keyed by account and team, like every C1 read.
import { useCallback, useEffect, useState } from 'react'
import { useAppStore } from '@/store'
import type { RunBoard } from '../../../../shared/cloud-bots/cloud-bots-board-wire'
import { RUN_BOARD_MAX_WAIT_MS } from '../../../../shared/cloud-bots/cloud-bots-board-wire'
import type { CloudBotsFailure } from '../../../../shared/cloud-bots-ipc/cloud-bots-ipc-contract'
import { cloudBotsCall, cloudBotsCancel, newCloudBotsRequestId } from './cloud-bots-call'
import { isTerminalPhase } from './cloud-bot-run-actions'

const RETRY_MIN_MS = 2_000
const RETRY_MAX_MS = 30_000

export type CloudBotRunBoardState =
  | { state: 'loading'; retry: () => void }
  | { state: 'unavailable'; retry: () => void }
  | { state: 'ready'; board: RunBoard; failure: CloudBotsFailure | null; retry: () => void }
  | { state: 'error'; failure: CloudBotsFailure; retry: () => void }

type Read = {
  key: string
  board: RunBoard | null
  failure: CloudBotsFailure | null
  /** A denial (403/404): nothing of this run is shown. */
  final: boolean
}

/** Answers that won't change by asking again. */
function isFinalFailure(failure: CloudBotsFailure): boolean {
  return (
    failure.status === 403 ||
    failure.status === 404 ||
    failure.code === 'not_available' ||
    failure.code === 'signed_out' ||
    failure.code === 'unauthenticated' ||
    failure.code === 'team_required' ||
    failure.code === 'invalid_params'
  )
}

/** Polls until the run settles, a denial, or the returned stop. */
function pollRunBoard(
  runId: string,
  onBoard: (board: RunBoard) => void,
  onFailure: (failure: CloudBotsFailure) => void
): () => void {
  let live = true
  let timer: ReturnType<typeof setTimeout> | null = null
  let version: number | undefined
  let delay = RETRY_MIN_MS
  // The poll in flight, cancelled when the board goes away so it doesn't hold a request open.
  let inFlight: string | null = null
  const poll = (): void => {
    const callId = newCloudBotsRequestId()
    inFlight = callId
    void cloudBotsCall(
      'runBoard',
      {
        runId,
        after: version,
        // The first read answers at once; later ones wait for the next change.
        waitMs: version === undefined ? 0 : RUN_BOARD_MAX_WAIT_MS
      },
      { callId }
    ).then((result) => {
      inFlight = null
      if (!live) {
        return
      }
      if (result.ok) {
        // A long poll that answers without a newer version would otherwise spin: wait first.
        const advanced = version === undefined || result.value.version > version
        delay = RETRY_MIN_MS
        version = result.value.version
        onBoard(result.value)
        if (!isTerminalPhase(result.value.phase)) {
          if (advanced) {
            poll()
          } else {
            timer = setTimeout(poll, RETRY_MIN_MS)
          }
        }
        return
      }
      onFailure(result.error)
      if (!isFinalFailure(result.error)) {
        timer = setTimeout(poll, delay)
        delay = Math.min(delay * 2, RETRY_MAX_MS)
      }
    })
  }
  poll()
  return () => {
    live = false
    if (timer) {
      clearTimeout(timer)
    }
    if (inFlight) {
      cloudBotsCancel(inFlight)
    }
  }
}

export function useCloudBotRunBoard(runId: string | null): CloudBotRunBoardState {
  const identity = useAppStore((state) => {
    const cloud = state.orcaProfileAuthStatus?.cloud
    return `${cloud?.userId ?? ''}/${cloud?.activeOrgId ?? ''}`
  })
  const key = runId ? `${identity}|${runId}` : null
  const [read, setRead] = useState<Read | null>(null)
  const [generation, setGeneration] = useState(0)
  useEffect(() => {
    if (!runId || !key) {
      return undefined
    }
    return pollRunBoard(
      runId,
      (board) => setRead({ key, board, failure: null, final: false }),
      (failure) =>
        setRead((last) => {
          const final = failure.status === 403 || failure.status === 404
          const board = !final && last?.key === key ? last.board : null
          return { key, board, failure, final }
        })
    )
  }, [runId, key, generation])
  const retry = useCallback(() => setGeneration((n) => n + 1), [])
  // A read for another run, account or team is never shown.
  const current = read?.key === key ? read : null
  if (current?.final) {
    return { state: 'unavailable', retry }
  }
  if (current?.board) {
    return { state: 'ready', board: current.board, failure: current.failure, retry }
  }
  if (current?.failure) {
    return { state: 'error', failure: current.failure, retry }
  }
  return { state: 'loading', retry }
}
