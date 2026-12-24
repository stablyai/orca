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
  return child
}

describe('antigravity-child-dependents', () => {
  it('blocks premature subagent completion while a nested grandchild subagent is still running', () => {
    const child = makeRepliedChild()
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

    // Grandchild goes idle -> child can settle once its turn ends.
    observeAntigravityChildDependentEntry(child.dependents, {
      step_index: 7,
      type: 'SYSTEM_MESSAGE',
      status: 'DONE',
      content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-24T18:00:00Z sender=system priority=MESSAGE_PRIORITY_HIGH content=Subagent ${GRANDCHILD_ID} has gone idle.\n</SYSTEM_MESSAGE>`
    })

    expect(hasOpenAntigravityChildDependents(child.dependents)).toBe(false)
    expect(shouldCompleteRepliedSubagent(child)).toBe(true)

    // Waking the known grandchild via send_message re-opens dependency; messaging root does not.
    observeAntigravityChildDependentEntry(child.dependents, {
      step_index: 8,
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      tool_calls: [{ name: 'send_message', args: { Recipient: `"${ROOT_ID}"` } }]
    })
    expect(hasOpenAntigravityChildDependents(child.dependents)).toBe(false)

    observeAntigravityChildDependentEntry(child.dependents, {
      step_index: 9,
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      tool_calls: [{ name: 'send_message', args: { Recipient: `"${GRANDCHILD_ID}"` } }]
    })
    expect(hasOpenAntigravityChildDependents(child.dependents)).toBe(true)
  })

  it('tracks non-daemon background commands across still-running notices and clears on terminal completion', () => {
    const child = makeRepliedChild()
    const taskId = `${CHILD_ID}/task-11`

    observeAntigravityChildDependentEntry(child.dependents, {
      step_index: 10,
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      tool_calls: [{ name: 'run_command', args: { CommandLine: '"tasklist /v"' } }]
    })
    observeAntigravityChildDependentEntry(child.dependents, {
      step_index: 11,
      type: 'GENERIC',
      status: 'RUNNING',
      content: `Tool is running as a background task with task id: ${taskId}\nTask Description: tasklist /v`
    })

    expect(shouldCompleteRepliedSubagent(child)).toBe(false)

    // Intermediate liveness notice does not clear the open background command.
    observeAntigravityChildDependentEntry(child.dependents, {
      step_index: 12,
      type: 'SYSTEM_MESSAGE',
      status: 'DONE',
      content: `[Message] timestamp=2026-12-24T18:01:00Z sender=${taskId} priority=MESSAGE_PRIORITY_HIGH content=Background command is still running after 90s: tasklist /v`
    })
    expect(shouldCompleteRepliedSubagent(child)).toBe(false)

    // Terminal finish notice clears the background command.
    observeAntigravityChildDependentEntry(child.dependents, {
      step_index: 13,
      type: 'SYSTEM_MESSAGE',
      status: 'DONE',
      content: `[Message] timestamp=2026-12-24T18:02:00Z sender=${taskId} priority=MESSAGE_PRIORITY_HIGH content=Task id "${taskId}" finished with result:\nCommand exited with code 0.`
    })
    expect(shouldCompleteRepliedSubagent(child)).toBe(true)
  })

  it('ignores daemon commands/schedules and distinguishes recurring cron from one-shot timers', () => {
    const dependents = createAntigravityChildDependents()

    // Daemon command and daemon cron do not hold completion.
    observeAntigravityChildDependentEntry(dependents, {
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      tool_calls: [
        { name: 'run_command', args: { CommandLine: '"pnpm dev"', IsDaemon: true } },
        { name: 'schedule', args: { CronExpression: '"*/5 * * * *"', IsDaemon: 'true' } }
      ]
    })
    observeAntigravityChildDependentEntry(dependents, {
      step_index: 2,
      type: 'GENERIC',
      status: 'RUNNING',
      content: `Tool is running as a background task with task id: ${CHILD_ID}/task-2`
    })
    observeAntigravityChildDependentEntry(dependents, {
      step_index: 3,
      type: 'GENERIC',
      status: 'RUNNING',
      content: `Tool is running as a background task with task id: ${CHILD_ID}/task-3`
    })
    expect(hasOpenAntigravityChildDependents(dependents)).toBe(false)

    // Recurring non-daemon cron stays open across ticks until killed; one-shot timer clears on fire.
    observeAntigravityChildDependentEntry(dependents, {
      step_index: 20,
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      tool_calls: [
        { name: 'schedule', args: { CronExpression: '"*/20 * * * *"' } },
        { name: 'schedule', args: { DurationSeconds: 30 } }
      ]
    })
    observeAntigravityChildDependentEntry(dependents, {
      step_index: 21,
      type: 'GENERIC',
      status: 'RUNNING',
      content: `Tool is running as a background task with task id: ${CHILD_ID}/task-21`
    })
    observeAntigravityChildDependentEntry(dependents, {
      step_index: 22,
      type: 'GENERIC',
      status: 'RUNNING',
      content: `Tool is running as a background task with task id: ${CHILD_ID}/task-22`
    })
    expect(dependents.backgroundTasks.size).toBe(2)

    // Cron tick keeps task-21 open; one-shot timer fire clears task-22.
    observeAntigravityChildDependentEntry(dependents, {
      step_index: 23,
      type: 'SYSTEM_MESSAGE',
      status: 'DONE',
      content: `[Message] timestamp=2026-12-24T18:02:00Z sender=${CHILD_ID}/task-21 priority=MESSAGE_PRIORITY_HIGH content=Cron check (iteration 1)`
    })
    observeAntigravityChildDependentEntry(dependents, {
      step_index: 24,
      type: 'SYSTEM_MESSAGE',
      status: 'DONE',
      content: `[Message] timestamp=2026-12-24T18:02:30Z sender=${CHILD_ID}/task-22 priority=MESSAGE_PRIORITY_HIGH content=Timer fired`
    })
    expect([...dependents.backgroundTasks.keys()]).toEqual([`${CHILD_ID}/task-21`])

    // manage_task kill clears the recurring cron.
    observeAntigravityChildDependentEntry(dependents, {
      step_index: 25,
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      tool_calls: [
        { name: 'manage_task', args: { Action: '"kill"', TaskId: `"${CHILD_ID}/task-21"` } }
      ]
    })
    expect(hasOpenAntigravityChildDependents(dependents)).toBe(false)

    clearAntigravityChildDependents(dependents)
    expect(dependents.knownNestedSubagents.size).toBe(0)
  })
})
