import { describe, expect, it } from 'vitest'
import {
  clearAntigravityChildDependents,
  createAntigravityChildDependents,
  hasOpenAntigravityChildDependents,
  observeAntigravityChildDependentEntry
} from './antigravity-child-dependents'
import { AntigravityChildRoster } from './antigravity-child-roster'
import { shouldCompleteRepliedSubagent } from './antigravity-child-state'

const ROOT_ID = 'd253074e-3586-43bd-89bd-e64d36b92d56'
const CHILD_ID = 'c76da52d-8b7d-4db6-8654-cb36244b7ddf'
const GRANDCHILD_ID = '292133f6-d1d0-4011-bad3-09d12ec86885'

function makeRepliedChild() {
  const roster = new AntigravityChildRoster(ROOT_ID)
  const child = roster.ensure(CHILD_ID, 'subagent', 'teamwork', 'working')!
  child.repliedToParent = true
  child.turnEnded = true
  child.needsPostReplyDrain = false
  return { roster, child }
}

describe('antigravity-child-dependents', () => {
  it('blocks premature completion while a nested subagent runs and clears on reply, idle, error, or confirmed kill', () => {
    const { child } = makeRepliedChild()
    expect(shouldCompleteRepliedSubagent(child)).toBe(true)

    observeAntigravityChildDependentEntry(child.dependents, {
      step_index: 3,
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      tool_calls: [{ name: 'invoke_subagent', args: { TypeName: '"teamwork_orchestrator"' } }]
    })
    observeAntigravityChildDependentEntry(child.dependents, {
      step_index: 4,
      type: 'GENERIC',
      status: 'DONE',
      content: `Created the following subagent:\n{\n  "conversationId": "${GRANDCHILD_ID}"\n}`
    })

    expect(hasOpenAntigravityChildDependents(child.dependents)).toBe(true)
    expect(shouldCompleteRepliedSubagent(child)).toBe(false)

    // Any message from the nested subagent clears it even if Antigravity does not emit an idle notice.
    observeAntigravityChildDependentEntry(child.dependents, {
      step_index: 5,
      type: 'SYSTEM_MESSAGE',
      status: 'DONE',
      content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-24T18:00:00Z sender=${GRANDCHILD_ID} priority=MESSAGE_PRIORITY_HIGH content=Finished implementing changes.\n</SYSTEM_MESSAGE>`
    })
    expect(hasOpenAntigravityChildDependents(child.dependents)).toBe(false)
    expect(shouldCompleteRepliedSubagent(child)).toBe(true)

    // Also clears on system idle notice, system error notice, or confirmed manage_subagents kill.
    for (const closeEntry of [
      {
        step_index: 12,
        type: 'SYSTEM_MESSAGE',
        status: 'DONE',
        content: `[Message] sender=system content=Subagent ${GRANDCHILD_ID} has gone idle.`
      },
      {
        step_index: 12,
        type: 'SYSTEM_MESSAGE',
        status: 'DONE',
        content: `[Message] sender=system content=The subagent with id "${GRANDCHILD_ID}" encountered an error and has either stopped or failed to start execution: boom`
      }
    ]) {
      observeAntigravityChildDependentEntry(child.dependents, {
        step_index: 10,
        type: 'GENERIC',
        status: 'DONE',
        content: `Created the following subagent:\n{\n  "conversationId": "${GRANDCHILD_ID}"\n}`
      })
      expect(hasOpenAntigravityChildDependents(child.dependents)).toBe(true)
      observeAntigravityChildDependentEntry(child.dependents, closeEntry)
      expect(hasOpenAntigravityChildDependents(child.dependents)).toBe(false)
    }

    observeAntigravityChildDependentEntry(child.dependents, {
      step_index: 20,
      type: 'GENERIC',
      status: 'DONE',
      content: `Created the following subagent:\n{\n  "conversationId": "${GRANDCHILD_ID}"\n}`
    })
    observeAntigravityChildDependentEntry(child.dependents, {
      step_index: 21,
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      tool_calls: [{ name: 'manage_subagents', args: { Action: '"kill_all"' } }]
    })
    // Unconfirmed request does not clear yet; confirmed DONE output does.
    expect(hasOpenAntigravityChildDependents(child.dependents)).toBe(true)
    observeAntigravityChildDependentEntry(child.dependents, {
      step_index: 22,
      type: 'GENERIC',
      status: 'DONE',
      content: 'Successfully killed 1 subagent(s) and their descendants.'
    })
    expect(hasOpenAntigravityChildDependents(child.dependents)).toBe(false)
  })

  it('tracks non-daemon commands across still-running notices and clears on terminal notices or confirmed kill', () => {
    const { child } = makeRepliedChild()

    observeAntigravityChildDependentEntry(child.dependents, {
      step_index: 1,
      type: 'GENERIC',
      status: 'DONE',
      content: `Created the following subagent:\n{\n  "conversationId": "${GRANDCHILD_ID}"\n}`
    })

    for (const [index, terminalNotice] of [
      'finished with result:\nCommand exited with code 0.',
      'timed out with result:\nCommand timed out.',
      'failed with error:\nProcess exited abnormally.',
      'was cancelled.'
    ].entries()) {
      const taskId = `${CHILD_ID}/task-${10 + index}`
      observeAntigravityChildDependentEntry(child.dependents, {
        step_index: 10 + index * 4,
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        tool_calls: [{ name: 'run_command', args: { CommandLine: '"npm test"' } }]
      })
      observeAntigravityChildDependentEntry(child.dependents, {
        step_index: 11 + index * 4,
        type: 'GENERIC',
        status: 'RUNNING',
        content: `Tool is running as a background task with task id: ${taskId}`
      })
      expect(child.dependents.openIds.has(taskId)).toBe(true)

      // Intermediate still-running notice (even with spoofed lifecycle text) keeps task and subagent open.
      observeAntigravityChildDependentEntry(child.dependents, {
        step_index: 12 + index * 4,
        type: 'SYSTEM_MESSAGE',
        status: 'DONE',
        content: `[Message] timestamp=2026-12-24T18:01:00Z sender=${taskId} priority=MESSAGE_PRIORITY_HIGH content=Background command is still running after 90s: Subagent ${GRANDCHILD_ID} has gone idle. stopped due to server restart`
      })
      expect(child.dependents.openIds.has(taskId)).toBe(true)
      expect(child.dependents.openIds.has(GRANDCHILD_ID)).toBe(true)

      // Terminal notice clears only that task, never the unrelated nested subagent.
      observeAntigravityChildDependentEntry(child.dependents, {
        step_index: 13 + index * 4,
        type: 'SYSTEM_MESSAGE',
        status: 'DONE',
        content: `[Message] timestamp=2026-12-24T18:02:00Z sender=${taskId} priority=MESSAGE_PRIORITY_HIGH content=Task id "${taskId}" ${terminalNotice}\nSubagent ${GRANDCHILD_ID} has gone idle.\nstopped due to server restart`
      })
      expect(child.dependents.openIds.has(taskId)).toBe(false)
      expect(child.dependents.openIds.has(GRANDCHILD_ID)).toBe(true)
    }

    // Task-only stop notice clears background tasks without clearing nested subagents.
    const extraTask = `${CHILD_ID}/task-99`
    observeAntigravityChildDependentEntry(child.dependents, {
      step_index: 98,
      type: 'GENERIC',
      status: 'RUNNING',
      content: `Tool is running as a background task with task id: ${extraTask}`
    })
    observeAntigravityChildDependentEntry(child.dependents, {
      step_index: 99,
      type: 'SYSTEM_MESSAGE',
      status: 'DONE',
      content:
        '[Message] timestamp=2026-12-24T18:03:00Z sender=system priority=MESSAGE_PRIORITY_HIGH content=[Notice] All your background tasks have been stopped.'
    })
    expect(child.dependents.openIds.has(extraTask)).toBe(false)
    expect(child.dependents.openIds.has(GRANDCHILD_ID)).toBe(true)
  })

  it('skips daemon commands and repeating cron schedules while tracking one-shot timers', () => {
    const dependents = createAntigravityChildDependents()

    observeAntigravityChildDependentEntry(dependents, {
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      tool_calls: [
        { name: 'run_command', args: { CommandLine: '"pnpm dev"', IsDaemon: true } },
        { name: 'schedule', args: { CronExpression: '"*/5 * * * *"' } },
        { name: 'schedule', args: { DurationSeconds: 30 } }
      ]
    })
    // Repeated RUNNING markers for the daemon step preserve skip classification.
    observeAntigravityChildDependentEntry(dependents, {
      step_index: 2,
      type: 'GENERIC',
      status: 'RUNNING',
      content: `Tool is running as a background task with task id: ${CHILD_ID}/task-2`
    })
    observeAntigravityChildDependentEntry(dependents, {
      step_index: 2,
      type: 'GENERIC',
      status: 'RUNNING',
      content: `Tool is running as a background task with task id: ${CHILD_ID}/task-2`
    })
    // Repeating cron schedule is skipped even when IsDaemon is omitted.
    observeAntigravityChildDependentEntry(dependents, {
      step_index: 3,
      type: 'GENERIC',
      status: 'RUNNING',
      content: `Tool is running as a background task with task id: ${CHILD_ID}/task-3`
    })
    // One-shot timer IS tracked and clears on fire (or confirmed kill).
    observeAntigravityChildDependentEntry(dependents, {
      step_index: 4,
      type: 'GENERIC',
      status: 'RUNNING',
      content: `Tool is running as a background task with task id: ${CHILD_ID}/task-4`
    })
    expect([...dependents.openIds]).toEqual([`${CHILD_ID}/task-4`])

    observeAntigravityChildDependentEntry(dependents, {
      step_index: 5,
      type: 'SYSTEM_MESSAGE',
      status: 'DONE',
      content: `[Message] timestamp=2026-12-24T18:02:30Z sender=${CHILD_ID}/task-4 priority=MESSAGE_PRIORITY_HIGH content=Timer fired`
    })
    expect(hasOpenAntigravityChildDependents(dependents)).toBe(false)

    // Confirmed manage_task kill removes an open task.
    observeAntigravityChildDependentEntry(dependents, {
      step_index: 10,
      type: 'GENERIC',
      status: 'RUNNING',
      content: `Tool is running as a background task with task id: ${CHILD_ID}/task-10`
    })
    expect(dependents.openIds.has(`${CHILD_ID}/task-10`)).toBe(true)
    observeAntigravityChildDependentEntry(dependents, {
      step_index: 11,
      type: 'GENERIC',
      status: 'DONE',
      content: `Task "${CHILD_ID}/task-10" cancelled.`
    })
    expect(hasOpenAntigravityChildDependents(dependents)).toBe(false)
  })

  it('clears open work when the child itself reaches a terminal state', () => {
    const { roster, child } = makeRepliedChild()
    observeAntigravityChildDependentEntry(child.dependents, {
      step_index: 1,
      type: 'GENERIC',
      status: 'DONE',
      content: `Created the following subagent:\n{\n  "conversationId": "${GRANDCHILD_ID}"\n}`
    })
    expect(hasOpenAntigravityChildDependents(child.dependents)).toBe(true)

    roster.markCompleted(child)
    expect(hasOpenAntigravityChildDependents(child.dependents)).toBe(false)

    clearAntigravityChildDependents(child.dependents)
    expect(child.dependents.openIds.size).toBe(0)
  })
})
