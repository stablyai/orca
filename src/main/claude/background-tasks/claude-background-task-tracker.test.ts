import { describe, expect, it } from 'vitest'
import { ClaudeBackgroundTaskTracker } from './claude-background-task-tracker'

describe('ClaudeBackgroundTaskTracker', () => {
  it('does not resurrect a settled background task on a late non-terminal task_updated frame', () => {
    const tracker = new ClaudeBackgroundTaskTracker(() => 1_000)

    tracker.observe({
      type: 'system',
      subtype: 'task_started',
      task_id: 'task-1',
      task_type: 'local_bash',
      description: 'Run build',
      is_backgrounded: true
    })
    expect(tracker.state?.tasks?.map((task) => task.id)).toEqual(['task-1'])
    expect(tracker.goalBackgroundWork).toBe('live')

    tracker.observe({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'task-1',
      status: 'completed'
    })
    expect(tracker.state).toBeNull()
    expect(tracker.stoppableTaskIds).toEqual([])
    expect(tracker.goalBackgroundWork).toBe('exited')

    const changed = tracker.observe({
      type: 'system',
      subtype: 'task_updated',
      task_id: 'task-1',
      patch: {
        status: 'running',
        description: 'Late update after completion',
        is_backgrounded: true
      }
    })
    expect(changed).toBe(false)
    expect(tracker.state).toBeNull()
    expect(tracker.stoppableTaskIds).toEqual([])
    expect(tracker.goalBackgroundWork).toBe('exited')
  })

  it('allows an authoritative background_tasks_changed roster to supersede terminal evidence', () => {
    const tracker = new ClaudeBackgroundTaskTracker(() => 1_000)

    tracker.observe({
      type: 'system',
      subtype: 'task_started',
      task_id: 'task-1',
      task_type: 'local_bash',
      is_backgrounded: true
    })
    tracker.observe({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'task-1',
      status: 'completed'
    })
    expect(tracker.state).toBeNull()

    tracker.observe({
      type: 'system',
      subtype: 'background_tasks_changed',
      tasks: [{ task_id: 'task-1', task_type: 'local_bash', status: 'running' }]
    })
    expect(tracker.state?.tasks?.map((task) => task.id)).toEqual(['task-1'])

    tracker.observe({
      type: 'system',
      subtype: 'task_updated',
      task_id: 'task-1',
      patch: { description: 'Updated after roster resume' }
    })
    expect(tracker.state?.tasks?.[0]?.description).toBe('Updated after roster resume')
  })

  it('ignores skip_transcript tasks in background_tasks_changed rosters', () => {
    const tracker = new ClaudeBackgroundTaskTracker(() => 1_000)

    tracker.observe({
      type: 'system',
      subtype: 'background_tasks_changed',
      tasks: [
        {
          task_id: 'hk-1',
          task_type: 'local_agent',
          status: 'running',
          skip_transcript: true
        },
        {
          task_id: 'amb-1',
          task_type: 'local_agent',
          status: 'running',
          ambient: true
        }
      ]
    })

    expect(tracker.state).toBeNull()
    expect(tracker.stoppableTaskIds).toEqual([])
    expect(tracker.goalBackgroundWork).toBe('exited')
  })
})
