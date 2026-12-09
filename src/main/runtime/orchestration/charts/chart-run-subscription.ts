import type { ChartRunStreamFrame } from '../../../../shared/orchestration/charts/chart-live-types'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { subscribeChartRunChanges } from './chart-run-events'
import { buildChartRunSnapshot } from './chart-run-read-model'

const SUBSCRIBE_DEBOUNCE_MS = 50

export function subscribeChartRun(
  runtime: Pick<OrcaRuntimeService, 'getOrchestrationDb'> &
    Partial<Pick<OrcaRuntimeService, 'getCrewReadModelHost'>>,
  runId: string,
  emit: (frame: ChartRunStreamFrame) => void,
  onMissing?: () => void
): () => void {
  const db = runtime.getOrchestrationDb()
  let closed = false
  let revision = 0
  let lastDigest: string | undefined
  let debounceTimer: ReturnType<typeof setTimeout> | undefined
  let unsubChart: (() => void) | undefined
  let unsubDbChanges: (() => void) | undefined
  let unsubClose: (() => void) | undefined

  const cleanup = () => {
    if (closed) {
      return
    }
    closed = true
    if (debounceTimer !== undefined) {
      clearTimeout(debounceTimer)
      debounceTimer = undefined
    }
    unsubChart?.()
    unsubDbChanges?.()
    unsubClose?.()
  }

  const pushSnapshot = (includeBegin: boolean) => {
    if (closed) {
      return
    }
    const base = buildChartRunSnapshot(runtime, db, runId, revision + 1)
    if (!base) {
      cleanup()
      if (onMissing) {
        onMissing()
      } else {
        emit({ type: 'end' })
      }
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

  unsubChart = subscribeChartRunChanges(db, (changedRunId) => {
    if (!changedRunId || changedRunId === runId) {
      schedulePush()
    }
  })
  const host = runtime.getCrewReadModelHost?.()
  unsubDbChanges = host?.orchestrationDbChanges?.subscribe(() => {
    schedulePush()
  })
  unsubClose = db.onClose(() => {
    cleanup()
  })

  return cleanup
}
