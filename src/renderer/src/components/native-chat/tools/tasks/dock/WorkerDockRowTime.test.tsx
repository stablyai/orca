// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { WorkerDockRowView } from './WorkerDockRow'
import { WorkerDockHostClockContext, WorkerDockRowTime } from './WorkerDockRowTime'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const BASE_ROW: WorkerDockRowView = {
  id: 'home/source/worker/attempt-1',
  dispatchId: 'attempt-1',
  source: 'source',
  kind: 'worker',
  name: 'Verifier',
  title: 'Review journal',
  model: null,
  state: 'running',
  changedAt: null,
  startedAt: null,
  reason: null,
  settlement: null,
  resultId: null,
  stoppable: true,
  ownerActionsAvailable: true
}

it('anchors running orchestration workers on changedAt (with startedAt fallback) and applies hostClockOffsetMs', () => {
  vi.stubGlobal('IntersectionObserver', undefined)
  const hostNow = Date.parse('2026-12-24T11:53:10Z')
  const dispatchCreatedAt = Date.parse('2026-12-24T11:43:50Z') // 9m 20s
  const turnStartedAt = Date.parse('2026-12-24T11:48:09Z') // 5m 1s
  vi.useFakeTimers({ now: hostNow + 120_000, toFake: ['Date'] })

  render(
    <WorkerDockHostClockContext.Provider value={120_000}>
      <WorkerDockRowTime
        row={{
          ...BASE_ROW,
          kind: 'worker',
          startedAt: dispatchCreatedAt,
          changedAt: turnStartedAt
        }}
        visible
      />
    </WorkerDockHostClockContext.Provider>
  )
  expect(screen.getByText('5m 1s')).toBeInTheDocument()

  cleanup()
  render(
    <WorkerDockHostClockContext.Provider value={120_000}>
      <WorkerDockRowTime
        row={{ ...BASE_ROW, kind: 'worker', startedAt: dispatchCreatedAt, changedAt: null }}
        visible
      />
    </WorkerDockHostClockContext.Provider>
  )
  expect(screen.getByText('9m 20s')).toBeInTheDocument()
})

it('preserves startedAt anchoring for running provider rows and relative time for non-running rows', () => {
  vi.stubGlobal('IntersectionObserver', undefined)
  const hostNow = Date.parse('2026-12-24T11:53:10Z')
  const subagentStartedAt = Date.parse('2026-12-24T11:45:00Z') // 8m 10s
  const subagentChangedAt = Date.parse('2026-12-24T11:50:10Z') // 3m 0s
  vi.useFakeTimers({ now: hostNow - 60_000, toFake: ['Date'] }) // client 1m behind host

  render(
    <WorkerDockHostClockContext.Provider value={-60_000}>
      <WorkerDockRowTime
        row={{
          ...BASE_ROW,
          kind: 'agent',
          state: 'running',
          startedAt: subagentStartedAt,
          changedAt: subagentChangedAt
        }}
        visible
      />
    </WorkerDockHostClockContext.Provider>
  )
  expect(screen.getByText('8m 10s')).toBeInTheDocument()

  cleanup()
  render(
    <WorkerDockHostClockContext.Provider value={-60_000}>
      <WorkerDockRowTime
        row={{
          ...BASE_ROW,
          kind: 'agent',
          state: 'idle',
          startedAt: subagentStartedAt,
          changedAt: subagentChangedAt
        }}
        visible
      />
    </WorkerDockHostClockContext.Provider>
  )
  expect(screen.getByText('3 minutes ago')).toBeInTheDocument()
})
