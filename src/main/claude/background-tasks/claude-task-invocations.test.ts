import { describe, expect, it } from 'vitest'
import { ClaudeTaskInvocations } from './claude-task-invocations'
import { createClaudeJournalTranslator } from '../structured/journal/claude-structured-journal-translation'

function started(
  taskId: string,
  toolUseId?: string,
  extra: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    type: 'system',
    subtype: 'task_started',
    task_id: taskId,
    ...(toolUseId ? { tool_use_id: toolUseId } : {}),
    task_type: 'local_bash',
    status: 'running',
    ...extra
  }
}

function completed(taskId: string, toolUseId?: string): Record<string, unknown> {
  return {
    type: 'system',
    subtype: 'task_notification',
    task_id: taskId,
    ...(toolUseId ? { tool_use_id: toolUseId } : {}),
    status: 'completed'
  }
}

function churnRetired(invocations: ClaudeTaskInvocations, prefix: string, count: number): void {
  for (let i = 0; i < count; i++) {
    const id = `${prefix}-done-${i}`
    const run = `${prefix}-run-${i}`
    invocations.observe(started(id, run))
    invocations.observe(completed(id, run))
  }
}

describe('ClaudeTaskInvocations retention', () => {
  it('keeps active, Monitor, forked-command, and kept tasks across retired and excluded churn', () => {
    let monitorToolLive = true
    const invocations = new ClaudeTaskInvocations(
      {
        background: (id) =>
          id === 'kept-live'
            ? {
                identity: { provider: 'orca', clientMessageId: 'task:kept-live' },
                generation: 1,
                linkage: { parentAgentId: 'kept-parent' }
              }
            : undefined,
        parent: () => undefined
      },
      (run) => monitorToolLive && run === 'run-monitor'
    )

    invocations.observe(started('open-live', 'run-open', { parent_task_id: 'parent-open' }))
    invocations.excludeMonitor('monitor-live', 'run-monitor')
    // Tool tracking clears once tool_result arrives; invocation.monitor must persist until ended.
    monitorToolLive = false
    invocations.observe(
      started('forked-live', undefined, {
        task_type: 'local_agent',
        is_backgrounded: false,
        spawn_depth: 1,
        description: '/review',
        ambient: true
      })
    )
    invocations.observe({
      type: 'system',
      subtype: 'task_progress',
      task_id: 'forked-live',
      ambient: true
    })
    // Restated kept task enters active via synthetic task_started.
    invocations.observe(started('kept-live', 'run-kept', { is_backgrounded: true }))

    churnRetired(invocations, 'batch', 600)
    for (let i = 0; i < 600; i++) {
      invocations.observe(
        started(`ambient-${i}`, `run-ambient-${i}`, {
          ambient: i % 2 === 0,
          skip_transcript: i % 2 === 1
        })
      )
    }

    expect(invocations.get('open-live')?.parentTaskId).toBe('parent-open')
    expect(invocations.get('monitor-live', 'run-monitor')?.monitor).toBe(true)
    expect(invocations.get('forked-live')).toMatchObject({
      forkedCommand: true,
      excluded: false
    })
    expect(invocations.get('kept-live', 'run-kept')?.parentTaskId).toBe('kept-parent')

    expect(invocations.get('batch-done-0')).toBeUndefined()
    expect(invocations.get('ambient-0')).toBeUndefined()
    expect(invocations.get('ambient-599')?.excluded).toBe(true)
  })

  it('preserves same-frame reads, stale-alias detection, restart promotion, and saved fallback', () => {
    const invocations = new ClaudeTaskInvocations({
      background: (id) =>
        id === 'evicted-task'
          ? {
              identity: { provider: 'orca', clientMessageId: 'task:evicted-task' },
              generation: 1,
              linkage: { parentAgentId: 'saved-parent' }
            }
          : undefined,
      parent: () => undefined
    })

    invocations.observe(started('owner', 'run-1', { parent_task_id: 'owner-parent' }))
    invocations.observe(completed('owner', 'run-1'))
    invocations.observe(started('owner', 'run-2', { parent_task_id: 'owner-parent' }))
    invocations.settle('owner', 'completed', 'run-2')

    // Same-frame consumers still resolve the settled invocation and detect stale aliases.
    expect(invocations.get('owner', 'run-2')?.ended?.status).toBe('completed')
    expect(invocations.parentOf('owner', 'run-2')).toBe('owner-parent')
    const staleProgress = {
      type: 'system',
      subtype: 'task_progress',
      task_id: 'owner',
      tool_use_id: 'run-1'
    }
    expect(invocations.selection(staleProgress, 'owner')?.current).toBe(false)

    // Restarting a retired task promotes it back to active, immune to subsequent retired churn.
    invocations.observe(started('owner', 'run-3'))
    invocations.observe(started('evicted-task', 'run-evicted'))
    invocations.observe(completed('evicted-task', 'run-evicted'))
    churnRetired(invocations, 'post-restart', 600)

    expect(invocations.get('owner')).toMatchObject({ toolUseId: 'run-3', ended: undefined })
    expect(invocations.get('evicted-task')).toBeUndefined()
    expect(invocations.parentOf('evicted-task', 'run-evicted')).toBe('saved-parent')
  })

  it('protects the current alias while evicting oldest historical aliases', () => {
    const invocations = new ClaudeTaskInvocations()

    // Stray historical frames on an active task must never evict task.current.toolUseId.
    invocations.observe(started('active-task', 'run-current'))
    for (let i = 0; i < 64; i++) {
      invocations.observe({
        type: 'system',
        subtype: 'task_progress',
        task_id: 'active-task',
        tool_use_id: `run-stray-${i}`
      })
    }
    expect(invocations.get('active-task', 'run-current')?.toolUseId).toBe('run-current')
    expect(invocations.get('active-task', 'run-stray-0')).toBeUndefined()
    expect(invocations.get('active-task', 'run-stray-63')?.toolUseId).toBe('run-stray-63')

    // Repeated restarts rotate older runs out while keeping the latest 32 runs including current.
    for (let i = 0; i < 64; i++) {
      invocations.observe(started('restarting-task', `run-${i}`))
      invocations.observe(completed('restarting-task', `run-${i}`))
    }
    expect(invocations.get('restarting-task', 'run-63')?.toolUseId).toBe('run-63')
    expect(invocations.get('restarting-task', 'run-0')).toBeUndefined()
    expect(invocations.get('restarting-task', 'run-32')?.toolUseId).toBe('run-32')
  })

  it('clears tracked invocations when the standalone journal translator is disposed', () => {
    const translator = createClaudeJournalTranslator({
      sink: {
        appendItem: () => {},
        appendTombstone: () => {},
        publish: () => {}
      }
    })
    translator.taskInvocations.observe(started('live-before-dispose', 'run-live'))
    translator.taskInvocations.observe(started('done-before-dispose', 'run-done'))
    translator.taskInvocations.observe(completed('done-before-dispose', 'run-done'))

    translator.dispose()

    expect(translator.taskInvocations.get('live-before-dispose')).toBeUndefined()
    expect(translator.taskInvocations.get('done-before-dispose')).toBeUndefined()
  })
})
