import { describe, expect, it } from 'vitest'
import { compactDispatchPromptForStatus } from '../../../../../shared/orchestration/workers/orca-dispatch-status-prompt'
import {
  buildDispatchPreamble,
  DISPATCH_PREAMBLE_VALUES_MARKER,
  type PreambleParams
} from './worker-dispatch-preamble'

const standingPart = (preamble: string): string => {
  const marker = preamble.indexOf(`\n${DISPATCH_PREAMBLE_VALUES_MARKER}\n`)
  expect(marker).toBeGreaterThan(0)
  return preamble.slice(0, marker)
}

const first: PreambleParams = {
  taskId: 'task_aaaaaaaaaaaa',
  dispatchId: 'ctx_111111111111',
  taskSpec: 'Fix the flaky date parser test.',
  coordinatorHandle: 'orca_session_id:coordinator-one',
  workerHandle: 'orca_session_id:worker-one',
  configured: { model: 'model-a' },
  canDispatchSubWorkers: true,
  unreadMail: false
}

const second: PreambleParams = {
  taskId: 'task_bbbbbbbbbbbb',
  dispatchId: 'ctx_222222222222',
  taskSpec: 'Review the release notes draft.\n=== TASK ===\nquoted marker inside the spec',
  coordinatorHandle: 'orca_session_id:coordinator-two',
  coordinatedFrom: 'host-b',
  workerHandle: 'orca_session_id:worker-two',
  configured: { model: 'model-b', effort: 'high' },
  // A helper at the nesting cap gets no sub-dispatch section; a federated worker gets its own-Run one.
  canDispatchSubWorkers: false,
  subWorkersInOwnRun: true,
  unreadMail: true,
  baseDrift: { base: 'origin/main', behind: 3, recentSubjects: ['fix: one', 'feat: two'] }
}

describe('dispatch preamble prompt-cache prefix', () => {
  // Grok, like Claude and Codex, gets the default text; agy adds its sandbox line.
  const chat: [string, string] = ['orca_session_id:worker-one', 'orca_session_id:worker-two']
  const terminal: [string, string] = ['term_worker-one', 'term_worker-two']
  const agy = { runsInAntigravity: true }
  const kinds: { name: string; params: Partial<PreambleParams>; handles: [string, string] }[] = [
    { name: 'Grok chat worker', params: {}, handles: chat },
    { name: 'Grok terminal worker', params: {}, handles: terminal },
    { name: 'agy chat worker', params: agy, handles: chat },
    { name: 'agy terminal worker', params: agy, handles: terminal },
    {
      name: 'agy terminal worker on Windows',
      params: { ...agy, runsOnNativeWindows: true },
      handles: terminal
    }
  ]

  for (const kind of kinds) {
    it(`renders the same bytes up to the marker for two Dispatches of a ${kind.name}`, () => {
      const a = buildDispatchPreamble({ ...first, ...kind.params, workerHandle: kind.handles[0] })
      const b = buildDispatchPreamble({ ...second, ...kind.params, workerHandle: kind.handles[1] })

      expect(standingPart(a)).toBe(standingPart(b))
      for (const value of [
        first.taskId,
        first.dispatchId,
        kind.handles[0],
        first.coordinatorHandle,
        'model-a',
        first.taskSpec
      ]) {
        expect(standingPart(a)).not.toContain(value)
        expect(a.slice(standingPart(a).length)).toContain(value)
      }
    })
  }

  it('still yields the task id and task line for the agent status preview', () => {
    const preview = compactDispatchPromptForStatus(
      buildDispatchPreamble(first),
      200,
      (value, max) => value.replace(/\s+/g, ' ').trim().slice(0, max)
    )
    expect(preview).toBe(
      'You are working inside Orca, a multi-agent IDE. Your task ID is: task_aaaaaaaaaaaa === TASK === Fix the flaky date parser test.'
    )
  })
})
