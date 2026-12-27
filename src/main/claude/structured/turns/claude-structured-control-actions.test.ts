import { describe, expect, it, vi } from 'vitest'
import { ClaudeChildWorkDecoder } from '../../child-work/claude-child-work-decoder'
import {
  ClaudeControlRequestError,
  ClaudeControlRequestTimeoutError
} from '../../sdk-transport/claude-agent-sdk-control-requests'
import { stopClaudeBackgroundTasks } from './claude-structured-control-actions'

function makeSession(
  stopTask: (taskId: string, options?: { timeoutMs?: number }) => Promise<void>
) {
  const childWork = new ClaudeChildWorkDecoder()
  const session = {
    childWork,
    connection: { stopTask }
  }
  return { session, childWork }
}

function startTask(
  childWork: ClaudeChildWorkDecoder,
  taskId: string,
  toolUseId = `tool-${taskId}`
) {
  childWork.observe({
    type: 'system',
    subtype: 'task_started',
    task_id: taskId,
    tool_use_id: toolUseId,
    task_type: 'local_agent',
    description: 'Background subagent'
  })
}

function finishTask(
  childWork: ClaudeChildWorkDecoder,
  taskId: string,
  toolUseId = `tool-${taskId}`
) {
  childWork.observe({
    type: 'system',
    subtype: 'task_notification',
    task_id: taskId,
    tool_use_id: toolUseId,
    status: 'completed'
  })
}

describe('stopClaudeBackgroundTasks', () => {
  it('reports stillRunning when stopTask refuses a task that remains listed', async () => {
    const stopTask = vi.fn(async () => {
      throw new ClaudeControlRequestError('stop_task', 'Task refused to stop')
    })
    const { session, childWork } = makeSession(stopTask)
    startTask(childWork, 'task-1')

    const result = await stopClaudeBackgroundTasks(session, 5_000, () => true, ['task-1'])

    expect(result).toEqual({ cancelled: false, stillRunning: true })
    expect(childWork.taskInvocations.get('task-1')?.stopRequested).toBeUndefined()
  })

  it('returns cancelled: false without stillRunning when stopTask refuses an already-ended or unknown task', async () => {
    const stopTask = vi.fn(async () => {
      throw new ClaudeControlRequestError('stop_task', 'Task not running')
    })
    const { session, childWork } = makeSession(stopTask)
    startTask(childWork, 'task-ended')
    finishTask(childWork, 'task-ended')

    const endedResult = await stopClaudeBackgroundTasks(session, 5_000, () => true, ['task-ended'])
    expect(endedResult).toEqual({ cancelled: false })
    expect(endedResult.stillRunning).toBeUndefined()

    const unknownResult = await stopClaudeBackgroundTasks(session, 5_000, () => true, [
      'task-unknown'
    ])
    expect(unknownResult).toEqual({ cancelled: false })
    expect(unknownResult.stillRunning).toBeUndefined()
  })

  it('does not report stillRunning when a task finishes while stopTask is in flight', async () => {
    let childWorkRef!: ClaudeChildWorkDecoder
    const stopTask = vi.fn(async (taskId: string) => {
      finishTask(childWorkRef, taskId)
      throw new ClaudeControlRequestError('stop_task', 'Task already finished')
    })
    const { session, childWork } = makeSession(stopTask)
    childWorkRef = childWork
    startTask(childWork, 'task-raced')

    const result = await stopClaudeBackgroundTasks(session, 5_000, () => true, ['task-raced'])

    expect(result).toEqual({ cancelled: false })
    expect(result.stillRunning).toBeUndefined()
  })

  it('preserves acknowledgements for stopped tasks while reporting stillRunning for a refused task', async () => {
    const stopTask = vi.fn(async (taskId: string) => {
      if (taskId === 'task-refused') {
        throw new ClaudeControlRequestError('stop_task', 'Refused')
      }
    })
    const { session, childWork } = makeSession(stopTask)
    startTask(childWork, 'task-ok')
    startTask(childWork, 'task-refused')
    const acknowledged: string[] = []

    const result = await stopClaudeBackgroundTasks(
      session,
      5_000,
      () => true,
      ['task-ok', 'task-refused'],
      (ack) => acknowledged.push(ack.taskId)
    )

    expect(acknowledged).toEqual(['task-ok'])
    expect(result).toEqual({ cancelled: true, stillRunning: true })
  })

  it('rethrows timeout errors instead of treating them as refusals', async () => {
    const stopTask = vi.fn(async () => {
      throw new ClaudeControlRequestTimeoutError('stop_task')
    })
    const { session, childWork } = makeSession(stopTask)
    startTask(childWork, 'task-timeout')

    await expect(
      stopClaudeBackgroundTasks(session, 5_000, () => true, ['task-timeout'])
    ).rejects.toBeInstanceOf(ClaudeControlRequestTimeoutError)
  })
})
