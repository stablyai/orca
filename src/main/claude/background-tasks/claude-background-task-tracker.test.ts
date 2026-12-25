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

  it('does not track an excluded ambient or skip_transcript task on a subsequent task_updated frame', () => {
    const tracker = new ClaudeBackgroundTaskTracker(() => 1_000)

    tracker.observe({
      type: 'system',
      subtype: 'task_started',
      task_id: 'ambient-1',
      task_type: 'local_bash',
      ambient: true
    })
    tracker.observe({
      type: 'system',
      subtype: 'task_started',
      task_id: 'skip-1',
      task_type: 'local_bash',
      skip_transcript: true
    })

    expect(
      tracker.observe({
        type: 'system',
        subtype: 'task_updated',
        task_id: 'ambient-1',
        patch: { is_backgrounded: true, description: 'Ambient work' }
      })
    ).toBe(false)
    expect(
      tracker.observe({
        type: 'system',
        subtype: 'task_updated',
        task_id: 'skip-1',
        patch: { is_backgrounded: true, description: 'Hidden work' }
      })
    ).toBe(false)
    expect(tracker.state).toBeNull()
    expect(tracker.goalBackgroundWork).toBe('exited')
  })

  it('still allows a terminal task_updated frame to refine a settled task outcome while another task runs', () => {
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
      subtype: 'task_started',
      task_id: 'task-2',
      task_type: 'local_bash',
      is_backgrounded: true
    })
    tracker.observe({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'task-1',
      status: 'completed'
    })
    expect(tracker.state?.settledTasks).toEqual([
      expect.objectContaining({ id: 'task-1', state: 'done' })
    ])

    const changed = tracker.observe({
      type: 'system',
      subtype: 'task_updated',
      task_id: 'task-1',
      patch: { status: 'failed' }
    })
    expect(changed).toBe(true)
    expect(tracker.state?.tasks?.map((task) => task.id)).toEqual(['task-2'])
    expect(tracker.state?.settledTasks).toEqual([
      expect.objectContaining({ id: 'task-1', state: 'blocked' })
    ])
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
})
