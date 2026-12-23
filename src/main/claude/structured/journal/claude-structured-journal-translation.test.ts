import { describe, expect, it } from 'vitest'
import { createClaudeJournalTranslator } from './claude-structured-journal-translation'

describe('createClaudeJournalTranslator disposal', () => {
  it('clears taskInvocations when the standalone translator is disposed', () => {
    const translator = createClaudeJournalTranslator({
      sink: {
        appendItem: () => {},
        appendTombstone: () => {},
        publish: () => {}
      }
    })

    translator.taskInvocations.observe({
      type: 'system',
      subtype: 'task_started',
      task_id: 'live-task',
      tool_use_id: 'run-live',
      task_type: 'local_bash',
      status: 'running'
    })
    translator.taskInvocations.observe({
      type: 'system',
      subtype: 'task_started',
      task_id: 'done-task',
      tool_use_id: 'run-done',
      task_type: 'local_bash',
      status: 'running'
    })
    translator.taskInvocations.observe({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'done-task',
      tool_use_id: 'run-done',
      status: 'completed'
    })

    expect(translator.taskInvocations.get('live-task')).toBeDefined()
    expect(translator.taskInvocations.get('done-task')).toBeDefined()

    translator.dispose()

    expect(translator.taskInvocations.get('live-task')).toBeUndefined()
    expect(translator.taskInvocations.get('live-task', 'run-live')).toBeUndefined()
    expect(translator.taskInvocations.get('done-task')).toBeUndefined()
    expect(translator.taskInvocations.get('done-task', 'run-done')).toBeUndefined()
  })
})
