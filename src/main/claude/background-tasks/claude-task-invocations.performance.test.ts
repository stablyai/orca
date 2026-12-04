import { describe, expect, it } from 'vitest'
import { ClaudeTaskInvocations } from './claude-task-invocations'

function measureRetainedRetiredTasks(totalTasks: number): number {
  const invocations = new ClaudeTaskInvocations()
  const completedCount = Math.floor(totalTasks / 2)
  for (let i = 0; i < totalTasks; i++) {
    const id = `task-${i}`
    const run = `run-${i}`
    if (i < completedCount) {
      invocations.observe({
        type: 'system',
        subtype: 'task_started',
        task_id: id,
        tool_use_id: run,
        task_type: 'local_bash',
        status: 'running'
      })
      invocations.observe({
        type: 'system',
        subtype: 'task_notification',
        task_id: id,
        tool_use_id: run,
        status: 'completed'
      })
    } else {
      invocations.observe({
        type: 'system',
        subtype: 'task_started',
        task_id: id,
        tool_use_id: run,
        task_type: 'local_bash',
        ambient: true
      })
    }
  }
  let retained = 0
  for (let i = 0; i < totalTasks; i++) {
    if (invocations.get(`task-${i}`) !== undefined) {
      retained += 1
    }
  }
  return retained
}

function measureRetainedAliases(totalRuns: number): { retained: number; currentPresent: boolean } {
  const invocations = new ClaudeTaskInvocations()
  for (let i = 0; i < totalRuns; i++) {
    const run = `run-${i}`
    invocations.observe({
      type: 'system',
      subtype: 'task_started',
      task_id: 'restarted-task',
      tool_use_id: run,
      task_type: 'local_agent',
      status: 'running'
    })
    invocations.observe({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'restarted-task',
      tool_use_id: run,
      status: 'completed'
    })
  }
  let retained = 0
  for (let i = 0; i < totalRuns; i++) {
    if (invocations.get('restarted-task', `run-${i}`) !== undefined) {
      retained += 1
    }
  }
  return {
    retained,
    currentPresent: invocations.get('restarted-task', `run-${totalRuns - 1}`) !== undefined
  }
}

describe('ClaudeTaskInvocations capacity bounds', () => {
  // Guards #39958 / STA-14612: retired completed and excluded tasks must stay bounded at 512 across N and 10N.
  it('bounds retired tasks to 512 at N=600 and 10N=6000', () => {
    expect(measureRetainedRetiredTasks(600)).toBe(512)
    expect(measureRetainedRetiredTasks(6_000)).toBe(512)
  })

  // Guards #39958 / STA-14612: per-task alias maps must stay bounded at 32 across N and 10N runs.
  it('bounds per-task aliases to 32 at N=64 and 10N=640', () => {
    expect(measureRetainedAliases(64)).toEqual({ retained: 32, currentPresent: true })
    expect(measureRetainedAliases(640)).toEqual({ retained: 32, currentPresent: true })
  })
})
