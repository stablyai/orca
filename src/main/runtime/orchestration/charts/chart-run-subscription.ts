import type { ChartRunStreamFrame } from '../../../../shared/orchestration/charts/chart-live-types'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { subscribeChartRunChanges } from './chart-run-events'
import { buildChartRunSnapshot } from './chart-run-read-model'

const SUBSCRIBE_DEBOUNCE_MS = 50

export function subscribeChartRun(
  runtime: Pick<OrcaRuntimeService, 'getOrchestrationDb'> &
    Partial<Pick<OrcaRuntimeService, 'getCrewReadModelHost'>>,
  runId: string,
  emit: (frame: ChartRunStreamFrame) => void
): () => void {
  const db = runtime.getOrchestrationDb()
  let closed = false
  let revision = 0
  let lastDigest: string | undefined
  let debounceTimer: ReturnType<typeof setTimeout> | undefined

  const pushSnapshot = (includeBegin: boolean) => {
    if (closed) {
      return
    }
    const base = buildChartRunSnapshot(runtime, db, runId, revision + 1)
    if (!base) {
      return
    }
    const { revision: _ignoredRevision, ...comparable } = base
    const digest = JSON.stringify(comparable)
    if (!includeBegin && digest === lastDigest) {
      return
    }
    revision += 1
    lastDigest = digest
    if (includeBegin) {
      emit({ type: 'begin' })
    }
    emit({ type: 'snapshot', snapshot: { ...base, revision } })
  }

  const schedulePush = () => {
    if (closed || debounceTimer !== undefined) {
      return
    }
    debounceTimer = setTimeout(() => {
      debounceTimer = undefined
      pushSnapshot(false)
    }, SUBSCRIBE_DEBOUNCE_MS)
  }

  pushSnapshot(true)

  const unsubChart = subscribeChartRunChanges(db, (changedRunId) => {
    if (!changedRunId || changedRunId === runId) {
      schedulePush()
    }
  })
  const host = runtime.getCrewReadModelHost?.()
  const unsubDbChanges = host?.orchestrationDbChanges?.subscribe(() => {
    schedulePush()
  })
  const unsubClose = db.onClose(() => {
    closed = true
    if (debounceTimer !== undefined) {
      clearTimeout(debounceTimer)
      debounceTimer = undefined
    }
  })

  return () => {
    if (closed) {
      return
    }
    closed = true
    if (debounceTimer !== undefined) {
      clearTimeout(debounceTimer)
      debounceTimer = undefined
    }
    unsubChart()
    unsubDbChanges?.()
    unsubClose()
  }
}
