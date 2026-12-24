import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import { waitForPromiseWithSignal } from '../../../../../../shared/concurrency/abort-signal-reason'
import { PrioritySemaphore } from '../../../../../../shared/concurrency/priority-semaphore'
import type { PtyRunningWorkObservation } from '../../../../../../shared/terminal/pty/lifecycle/terminal-process-inspection'
import type { ResourcePtyGroup, ResourcePtyRow } from './resource-pty-view-model'

const MAX_CONCURRENT_INSPECTIONS = 4
const WORKSPACE_END_CHECK_TIMEOUT_MS = 4_000
const inspectionSlots = new PrioritySemaphore(MAX_CONCURRENT_INSPECTIONS)

async function inspectRunningWork(
  row: ResourcePtyRow,
  runningWorkSinceMs: number,
  runningWorkCheckId: string,
  signal: AbortSignal
): Promise<PtyRunningWorkObservation> {
  const { id, incarnationId } = row.session
  if (!incarnationId || signal.aborted) {
    return 'unverifiable'
  }
  try {
    const release = await inspectionSlots.acquire(0, signal)
    try {
      if (signal.aborted) {
        return 'unverifiable'
      }
      const inspection = await window.api.pty.inspectProcess(id, {
        expectedIncarnationId: incarnationId,
        runningWorkSinceMs,
        runningWorkCheckId
      })
      return inspection.runningWork ?? 'unverifiable'
    } finally {
      release()
    }
  } catch {
    return 'unverifiable'
  }
}

export async function checkResourcePtysRunningWork(
  rows: readonly ResourcePtyRow[],
  cancellation: AbortSignal
): Promise<ReadonlyMap<string, PtyRunningWorkObservation>> {
  const observed = new Map<string, PtyRunningWorkObservation>()
  const inspectable = rows.filter((row) => row.session.idleFencedTermination !== false)
  if (inspectable.length === 0) {
    return observed
  }
  const runningWorkSinceMs = Date.now()
  const runningWorkCheckId = createBrowserUuid()
  const signal = AbortSignal.any([
    cancellation,
    AbortSignal.timeout(WORKSPACE_END_CHECK_TIMEOUT_MS)
  ])
  const cancel = () => window.api.pty.cancelRunningWorkCheck(runningWorkCheckId)
  signal.addEventListener('abort', cancel, { once: true })
  const pending = inspectable.values()
  const inspect = async (): Promise<void> => {
    while (!signal.aborted) {
      const next = pending.next()
      if (next.done) {
        return
      }
      const row = next.value
      const work = await inspectRunningWork(row, runningWorkSinceMs, runningWorkCheckId, signal)
      if (!signal.aborted) {
        observed.set(row.identity, work)
      }
    }
  }
  const scan = Promise.all(
    Array.from({ length: Math.min(inspectable.length, MAX_CONCURRENT_INSPECTIONS) }, inspect)
  )
  await waitForPromiseWithSignal(scan, signal).catch(() => undefined)
  signal.removeEventListener('abort', cancel)
  return observed
}

type PendingWorkspaceCheck = {
  group: ResourcePtyGroup
  targets: readonly ResourcePtyRow[]
  observations: ReadonlyMap<string, PtyRunningWorkObservation>
}

export function useResourcePtyWorkspaceCheck(
  active: boolean,
  waitingForRefresh: boolean,
  onChecked: (
    group: ResourcePtyGroup,
    rows: readonly ResourcePtyRow[],
    observations: ReadonlyMap<string, PtyRunningWorkObservation>
  ) => void
) {
  const [checkingGroup, setCheckingGroup] = useState<string | null>(null)
  const check = useRef<AbortController | null>(null)
  const pending = useRef<PendingWorkspaceCheck | null>(null)
  const waiting = useRef(waitingForRefresh)
  const latestOnChecked = useLatestHandler(onChecked)
  useLayoutEffect(() => {
    waiting.current = waitingForRefresh
  })
  useLayoutEffect(() => {
    if (!active) {
      return
    }
    return () => {
      check.current?.abort()
      check.current = null
      pending.current = null
      setCheckingGroup(null)
    }
  }, [active])
  useEffect(() => {
    if (!active || waitingForRefresh || !pending.current) {
      return
    }
    const completed = pending.current
    pending.current = null
    setCheckingGroup(null)
    latestOnChecked(completed.group, completed.targets, completed.observations)
  }, [active, waitingForRefresh, latestOnChecked])
  const start = useCallback(
    (group: ResourcePtyGroup, targets: readonly ResourcePtyRow[]) => {
      if (check.current || pending.current || targets.length === 0) {
        return
      }
      const controller = new AbortController()
      check.current = controller
      setCheckingGroup(group.key)
      const checked = targets.filter(
        (row) => !skipsEndAllRunningWorkCheck(row, group.kind === 'unbound')
      )
      void checkResourcePtysRunningWork(checked, controller.signal).then((observations) => {
        if (check.current === controller) {
          check.current = null
        }
        if (controller.signal.aborted) {
          return
        }
        if (waiting.current) {
          pending.current = { group, targets, observations }
          return
        }
        setCheckingGroup(null)
        latestOnChecked(group, targets, observations)
      })
    },
    [latestOnChecked]
  )
  return { checkingGroup, start }
}

/** A protected agent's terminal on a host that takes the idle fence: the host refuses it for its owner. */
export function skipsEndAllRunningWorkCheck(row: ResourcePtyRow, protectAgents: boolean): boolean {
  return (
    protectAgents &&
    row.session.agentOwnership === 'present' &&
    row.session.idleFencedTermination !== false
  )
}

/** What an End all must confirm. A protected agent's terminal is refused for its owner instead, unless its
 * older host can't take the idle fence; then it counts as unchecked so the group goes to the confirm path. */
export function countEndAllRunningWork(
  rows: readonly ResourcePtyRow[],
  observations: ReadonlyMap<string, PtyRunningWorkObservation>,
  protectAgents: boolean
): { runningCount: number; unverifiableCount: number } {
  let runningCount = 0
  let unverifiableCount = 0
  for (const row of rows) {
    if (skipsEndAllRunningWorkCheck(row, protectAgents)) {
      continue
    }
    const observation = observations.get(row.identity)
    if (observation === 'running') {
      runningCount += 1
    } else if (observation !== 'idle') {
      unverifiableCount += 1
    }
  }
  return { runningCount, unverifiableCount }
}
