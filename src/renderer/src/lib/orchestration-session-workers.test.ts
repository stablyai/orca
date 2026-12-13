import { describe, expect, it } from 'vitest'
import type { OrchestrationSessionWorker } from '../../../shared/orchestration-session-workers'
import { sameWorker } from './orchestration-session-workers'

function makeWorker(
  overrides: Partial<OrchestrationSessionWorker> = {}
): OrchestrationSessionWorker {
  return {
    dispatchId: 'disp_1',
    taskId: 'task_1',
    runId: 'run_1',
    title: 'Run test suite',
    agent: 'claude',
    state: 'working',
    activity: 'working',
    pendingQuestion: false,
    liveness: 'live',
    host: 'local',
    worktreeId: 'wt_1',
    address: 'structworker_1',
    paneKey: 'pane_1',
    chatSessionId: 'session_1',
    startedAt: 1_000,
    settledAt: null,
    summary: null,
    progressNote: null,
    progressUpdatedAt: null,
    ...overrides
  }
}

describe('sameWorker', () => {
  it('treats workers with value-equal backgroundWait as equal', () => {
    const a = makeWorker({ backgroundWait: { since: 2_000, commands: ['pnpm test'] } })
    const b = makeWorker({ backgroundWait: { since: 2_000, commands: ['pnpm test'] } })
    expect(sameWorker(a, b)).toBe(true)
    expect(sameWorker(makeWorker(), makeWorker())).toBe(true)
  })

  it('detects when backgroundWait appears or clears', () => {
    const active = makeWorker()
    const waiting = makeWorker({ backgroundWait: { since: 2_000, commands: ['pnpm test'] } })
    expect(sameWorker(active, waiting)).toBe(false)
    expect(sameWorker(waiting, active)).toBe(false)
  })

  it('detects changes to backgroundWait timestamp or commands', () => {
    const waiting = makeWorker({ backgroundWait: { since: 2_000, commands: ['pnpm test'] } })
    const later = makeWorker({ backgroundWait: { since: 3_000, commands: ['pnpm test'] } })
    const otherCommand = makeWorker({ backgroundWait: { since: 2_000, commands: ['pnpm build'] } })
    const extraCommand = makeWorker({
      backgroundWait: { since: 2_000, commands: ['pnpm test', 'pnpm lint'] }
    })

    expect(sameWorker(waiting, later)).toBe(false)
    expect(sameWorker(waiting, otherCommand)).toBe(false)
    expect(sameWorker(waiting, extraCommand)).toBe(false)
  })
})
