import { expect, it } from 'vitest'
import type { NativeChatTaskList } from '../../../../../../src/shared/native-chat/input/task-lists/native-chat-task-list'
import {
  liveRailOnlyEndedWorkflows,
  liveRailPills,
  type LiveRailWork,
  type LiveRailWorkflow
} from './mobile-native-chat-live-rail-model'

function workflow(state: 'unknown' | 'failed', ended: boolean): LiveRailWorkflow {
  return {
    id: `${state}-${ended}`,
    title: 'run',
    run: { state, done: 0, running: 0, total: 1, failed: state === 'failed' ? 1 : 0, phases: [] },
    error: null,
    startedAt: 1,
    waiting: false,
    task: null,
    ended
  }
}

it('calls work finished only once it ended, not when contact with it is lost', () => {
  const read = (workflows: LiveRailWorkflow[], plan: NativeChatTaskList | null = null) => {
    const work: LiveRailWork = { tasks: [], workflows, unlisted: false, workers: [], plan }
    const pill = liveRailPills(work).find((each) => each.kind === 'workflows')!
    return [pill.count, pill.failures, liveRailOnlyEndedWorkflows(work)]
  }
  const lost = workflow('unknown', false)
  const failed = workflow('failed', true)
  const step = (status: 'in_progress' | 'completed'): NativeChatTaskList => ({
    tasks: [{ content: 'Step', status }]
  })

  expect(read([lost])).toEqual([1, 0, false])
  expect(read([lost, failed])).toEqual([1, 1, false])
  expect(read([failed], step('in_progress'))).toEqual([1, 1, false])
  expect(read([failed], step('completed'))).toEqual([1, 1, true])
})
