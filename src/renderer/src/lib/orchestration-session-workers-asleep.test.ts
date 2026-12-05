// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type {
  OrchestrationSessionWorker,
  OrchestrationSessionWorkersResult
} from '../../../shared/orchestration-session-workers'
import {
  disposeOrchestrationSessionWorkers,
  noteOrchestrationSessionWorkersChanged,
  useOrchestrationSessionsWorkers
} from './orchestration-session-workers'

const answers = vi.hoisted((): { next: OrchestrationSessionWorkersResult[] } => ({ next: [] }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async () => answers.next.shift() ?? { workers: [], workerNotices: true }
}))

const LOCAL = { kind: 'local' } as const
const SESSION = 'session-asleep-feed'

const worker: OrchestrationSessionWorker = {
  dispatchId: 'ctx_1',
  taskId: 'task_1',
  runId: 'run_1',
  title: 'Tidy the notes',
  agent: 'claude',
  state: 'working',
  activity: 'done',
  liveness: 'live',
  host: 'local',
  worktreeId: null,
  paneKey: null,
  chatSessionId: 'session-worker',
  startedAt: 1,
  settledAt: null
}

afterEach(() => {
  cleanup()
  disposeOrchestrationSessionWorkers(LOCAL, SESSION)
})

it('shows a worker falling asleep even when nothing else about it changed', async () => {
  answers.next = [
    { workers: [worker], workerNotices: true },
    { workers: [{ ...worker, agentAsleep: true }], workerNotices: true }
  ]
  const { result } = renderHook(() =>
    useOrchestrationSessionsWorkers(LOCAL, [SESSION], { visible: true })
  )
  await waitFor(() => expect(result.current.get(SESSION)).toEqual([worker]))
  act(() => noteOrchestrationSessionWorkersChanged(null, SESSION))
  await waitFor(() => expect(result.current.get(SESSION)?.[0]?.agentAsleep).toBe(true))
})
