import { describe, expect, it } from 'vitest'
import {
  liveRailNotAllRunning,
  liveRailOpenWorkers,
  liveRailPills,
  type LiveRailWork,
  type LiveRailWorker
} from './mobile-native-chat-live-rail-model'

const DAY = 24 * 60 * 60_000
const NOW = 100 * DAY

function worker(id: string, state: LiveRailWorker['state'], startedAt: number): LiveRailWorker {
  return {
    kind: 'worker',
    id,
    dispatchId: id,
    source: 'chat',
    name: id,
    title: id,
    model: null,
    state,
    changedAt: startedAt,
    startedAt,
    reason: null,
    settlement: null,
    resultId: null,
    stoppable: false,
    ownerActionsAvailable: true
  }
}

function workOf(...workers: LiveRailWorker[]): LiveRailWork {
  return { workers, tasks: [], finished: [], workflows: [], unlisted: false, plan: null }
}

function read(work: LiveRailWork) {
  return liveRailPills(work).map(({ kind, count, startedAt }) => ({ kind, count, startedAt }))
}

// Guards the phone reporting days of work from workers that had stopped or gone idle.
describe('live rail workers', () => {
  it('never counts or times an idle or stopped worker as running', () => {
    const stopped = worker('stopped', 'unexpected', NOW - 4 * DAY)
    const idle = worker('idle', 'idle', NOW - 3 * DAY)
    const running = worker('running', 'running', NOW - 60_000)

    const mixed = workOf(stopped, idle, running)
    expect(read(mixed)).toEqual([
      { kind: 'failed', count: 1, startedAt: null },
      { kind: 'workers', count: 1, startedAt: NOW - 60_000 }
    ])
    expect(liveRailOpenWorkers(mixed).map(({ id }) => id)).toEqual(['running', 'idle'])

    const noneRunning = workOf(stopped, idle)
    expect(read(noneRunning)).toEqual([
      { kind: 'failed', count: 1, startedAt: null },
      { kind: 'workers', count: 1, startedAt: null }
    ])
    expect(liveRailNotAllRunning(noneRunning)).toBe(true)
  })

  it('keeps counting and timing a running worker however long it runs', () => {
    const work = workOf(
      worker('recent', 'running', NOW - 60_000),
      worker('long', 'running', NOW - 30 * DAY)
    )
    expect(read(work)).toEqual([{ kind: 'workers', count: 2, startedAt: NOW - 30 * DAY }])
    expect(liveRailNotAllRunning(work)).toBe(false)
  })
})
