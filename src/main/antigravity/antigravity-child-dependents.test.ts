import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  antigravityTranscriptPath,
  emptyFileTail,
  seedFileTailAtEnd
} from './antigravity-brain-paths'
import {
  clearAntigravityChildDependents,
  clearOpenAntigravityChildDependents,
  createAntigravityChildDependents,
  hasOpenAntigravityChildDependents,
  observeAntigravityChildDependentEntry
} from './antigravity-child-dependents'
import { AntigravityChildRoster } from './antigravity-child-roster'
import { shouldCompleteRepliedSubagent } from './antigravity-child-state'
import { createAntigravityChildTranscriptEmitter } from './antigravity-child-transcript-emitter'

const ROOT_ID = 'd253074e-3586-43bd-89bd-e64d36b92d56'
const CHILD_ID = 'c76da52d-8b7d-4db6-8654-cb36244b7ddf'
const GRANDCHILD_ID = '292133f6-d1d0-4011-bad3-09d12ec86885'

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

function makeRepliedChild() {
  const roster = new AntigravityChildRoster(ROOT_ID)
  const child = roster.ensure(CHILD_ID, 'subagent', 'teamwork', 'working')!
  child.repliedToParent = true
  child.turnEnded = true
  child.needsPostReplyDrain = false
  return { roster, child }
}

async function writeTranscript(brainDir: string, id: string, entries: Record<string, unknown>[]) {
  const path = antigravityTranscriptPath(brainDir, id)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, `${entries.map((entry) => JSON.stringify(entry)).join('\n')}\n`, 'utf8')
  return path
}

describe('antigravity-child-dependents', () => {
  it('blocks premature subagent completion while a nested grandchild is running and requires confirmed outcomes', () => {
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

    // Unconfirmed kill request or failed kill result must NOT drop the open grandchild.
    observeAntigravityChildDependentEntry(child.dependents, {
      step_index: 5,
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      tool_calls: [
        {
          name: 'manage_subagents',
          args: { Action: '"kill"', ConversationIds: `["${GRANDCHILD_ID}"]` }
        }
      ]
    })
    expect(hasOpenAntigravityChildDependents(child.dependents)).toBe(true)
    observeAntigravityChildDependentEntry(child.dependents, {
      step_index: 6,
      type: 'GENERIC',
      status: 'ERROR',
      content: 'Encountered error in step execution: kill rejected'
    })
    expect(hasOpenAntigravityChildDependents(child.dependents)).toBe(true)

    // Grandchild goes idle -> child can settle once its turn ends.
    observeAntigravityChildDependentEntry(child.dependents, {
      step_index: 7,
      type: 'SYSTEM_MESSAGE',
      status: 'DONE',
      content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-24T18:00:00Z sender=system priority=MESSAGE_PRIORITY_HIGH content=Subagent ${GRANDCHILD_ID} has gone idle.\n</SYSTEM_MESSAGE>`
    })
    expect(hasOpenAntigravityChildDependents(child.dependents)).toBe(false)
    expect(shouldCompleteRepliedSubagent(child)).toBe(true)

    // Unconfirmed or failed send_message does NOT re-open the grandchild.
    observeAntigravityChildDependentEntry(child.dependents, {
      step_index: 8,
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      tool_calls: [{ name: 'send_message', args: { Recipient: `"${GRANDCHILD_ID}"` } }]
    })
    expect(hasOpenAntigravityChildDependents(child.dependents)).toBe(false)
    observeAntigravityChildDependentEntry(child.dependents, {
      step_index: 9,
      type: 'GENERIC',
      status: 'ERROR',
      content: `Encountered error in step execution: recipient "${GRANDCHILD_ID}" is not active`
    })
    expect(hasOpenAntigravityChildDependents(child.dependents)).toBe(false)

    // Confirmed send_message to root does not open a dependent; confirmed send to known grandchild does.
    observeAntigravityChildDependentEntry(child.dependents, {
      step_index: 10,
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      tool_calls: [
        { name: 'send_message', args: { Recipient: `"${ROOT_ID}"` } },
        { name: 'send_message', args: { Recipient: `"${GRANDCHILD_ID}"` } }
      ]
    })
    observeAntigravityChildDependentEntry(child.dependents, {
      step_index: 11,
      type: 'GENERIC',
      status: 'DONE',
      content: `Message sent to "${ROOT_ID}".`
    })
    expect(hasOpenAntigravityChildDependents(child.dependents)).toBe(false)
    observeAntigravityChildDependentEntry(child.dependents, {
      step_index: 12,
      type: 'GENERIC',
      status: 'DONE',
      content: `Message sent to "${GRANDCHILD_ID}".`
    })
    expect(hasOpenAntigravityChildDependents(child.dependents)).toBe(true)

    // Confirmed manage_subagents kill clears the grandchild.
    observeAntigravityChildDependentEntry(child.dependents, {
      step_index: 13,
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      tool_calls: [{ name: 'manage_subagents', args: { Action: '"kill_all"' } }]
    })
    expect(hasOpenAntigravityChildDependents(child.dependents)).toBe(true)
    observeAntigravityChildDependentEntry(child.dependents, {
      step_index: 14,
      type: 'GENERIC',
      status: 'DONE',
      content: 'Successfully killed 1 subagent(s) and their descendants.'
    })
    expect(hasOpenAntigravityChildDependents(child.dependents)).toBe(false)
  })

  it('recognizes all terminal task notices and ignores spoofed lifecycle phrases from non-system senders', () => {
    const { child } = makeRepliedChild()

    // Track a nested subagent alongside a background command.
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
      expect(child.dependents.backgroundTasks.has(taskId)).toBe(true)

      // Still-running notice whose output mentions lifecycle phrases must NOT clear anything.
      observeAntigravityChildDependentEntry(child.dependents, {
        step_index: 12 + index * 4,
        type: 'SYSTEM_MESSAGE',
        status: 'DONE',
        content: `[Message] timestamp=2026-12-24T18:01:00Z sender=${taskId} priority=MESSAGE_PRIORITY_HIGH content=Background command is still running after 90s: Subagent ${GRANDCHILD_ID} has gone idle. stopped due to server restart`
      })
      expect(child.dependents.backgroundTasks.has(taskId)).toBe(true)
      expect(child.dependents.nestedSubagents.has(GRANDCHILD_ID)).toBe(true)

      // Terminal notice clears only that task, never the unrelated nested subagent.
      observeAntigravityChildDependentEntry(child.dependents, {
        step_index: 13 + index * 4,
        type: 'SYSTEM_MESSAGE',
        status: 'DONE',
        content: `[Message] timestamp=2026-12-24T18:02:00Z sender=${taskId} priority=MESSAGE_PRIORITY_HIGH content=Task id "${taskId}" ${terminalNotice}\nSubagent ${GRANDCHILD_ID} has gone idle.\nstopped due to server restart`
      })
      expect(child.dependents.backgroundTasks.has(taskId)).toBe(false)
      expect(child.dependents.nestedSubagents.has(GRANDCHILD_ID)).toBe(true)
    }

    // Task-only stop notice clears background tasks without clearing nested subagents.
    const extraTask = `${CHILD_ID}/task-99`
    observeAntigravityChildDependentEntry(child.dependents, {
      step_index: 98,
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      tool_calls: [{ name: 'run_command', args: { CommandLine: '"sleep 60"' } }]
    })
    observeAntigravityChildDependentEntry(child.dependents, {
      step_index: 99,
      type: 'GENERIC',
      status: 'RUNNING',
      content: `Tool is running as a background task with task id: ${extraTask}`
    })
    observeAntigravityChildDependentEntry(child.dependents, {
      step_index: 100,
      type: 'SYSTEM_MESSAGE',
      status: 'DONE',
      content:
        '[Message] timestamp=2026-12-24T18:03:00Z sender=system priority=MESSAGE_PRIORITY_HIGH content=[Notice] All your background tasks have been stopped.'
    })
    expect(child.dependents.backgroundTasks.size).toBe(0)
    expect(child.dependents.nestedSubagents.has(GRANDCHILD_ID)).toBe(true)
  })

  it('ignores daemon commands/schedules across preliminary running entries and confirms manage_task kill', () => {
    const dependents = createAntigravityChildDependents()

    observeAntigravityChildDependentEntry(dependents, {
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      tool_calls: [
        { name: 'run_command', args: { CommandLine: '"pnpm dev"', IsDaemon: true } },
        { name: 'schedule', args: { CronExpression: '"*/5 * * * *"', IsDaemon: 'true' } }
      ]
    })
    // A preliminary marker-less RUNNING GENERIC entry must not drop the daemon metadata.
    observeAntigravityChildDependentEntry(dependents, {
      step_index: 2,
      type: 'GENERIC',
      status: 'RUNNING',
      content: 'Starting command...'
    })
    // Repeated RUNNING markers for the same daemon step still preserve daemon classification.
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
    observeAntigravityChildDependentEntry(dependents, {
      step_index: 3,
      type: 'GENERIC',
      status: 'RUNNING',
      content: `Tool is running as a background task with task id: ${CHILD_ID}/task-3`
    })
    expect(hasOpenAntigravityChildDependents(dependents)).toBe(false)

    // Recurring non-daemon cron stays open across ticks until manage_task kill is confirmed.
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

    // Request alone does not remove task-21; confirmed DONE output does.
    observeAntigravityChildDependentEntry(dependents, {
      step_index: 25,
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      tool_calls: [
        { name: 'manage_task', args: { Action: '"kill"', TaskId: `"${CHILD_ID}/task-21"` } }
      ]
    })
    expect(hasOpenAntigravityChildDependents(dependents)).toBe(true)
    observeAntigravityChildDependentEntry(dependents, {
      step_index: 26,
      type: 'GENERIC',
      status: 'DONE',
      content: `Task "${CHILD_ID}/task-21" cancelled.`
    })
    expect(hasOpenAntigravityChildDependents(dependents)).toBe(false)

    clearOpenAntigravityChildDependents(dependents)
    clearAntigravityChildDependents(dependents)
    expect(dependents.knownNestedSubagents.size).toBe(0)
  })

  it('preserves known nested-subagent identities across terminal transitions', () => {
    const { roster, child } = makeRepliedChild()
    observeAntigravityChildDependentEntry(child.dependents, {
      step_index: 1,
      type: 'GENERIC',
      status: 'DONE',
      content: `Created the following subagent:\n{\n  "conversationId": "${GRANDCHILD_ID}"\n}`
    })
    observeAntigravityChildDependentEntry(child.dependents, {
      step_index: 2,
      type: 'SYSTEM_MESSAGE',
      status: 'DONE',
      content: `[Message] sender=system content=Subagent ${GRANDCHILD_ID} has gone idle.`
    })

    roster.markCompleted(child)
    roster.resetForWork(child)
    expect(child.dependents.knownNestedSubagents.has(GRANDCHILD_ID)).toBe(true)

    observeAntigravityChildDependentEntry(child.dependents, {
      step_index: 10,
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      tool_calls: [{ name: 'send_message', args: { Recipient: `"${GRANDCHILD_ID}"` } }]
    })
    observeAntigravityChildDependentEntry(child.dependents, {
      step_index: 11,
      type: 'GENERIC',
      status: 'DONE',
      content: `Message sent to "${GRANDCHILD_ID}".`
    })
    expect(hasOpenAntigravityChildDependents(child.dependents)).toBe(true)
  })

  it('hydrates prior dependents up to a seeded retired cursor without replaying old output', async () => {
    const brainDir = await mkdtemp(join(tmpdir(), 'orca-agy-dependents-'))
    tempDirs.push(brainDir)

    const transcriptPath = await writeTranscript(brainDir, CHILD_ID, [
      {
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        content: 'Old output that must not replay',
        tool_calls: [{ name: 'invoke_subagent', args: { TypeName: '"worker"' } }]
      },
      {
        step_index: 2,
        type: 'GENERIC',
        status: 'DONE',
        content: `Created the following subagent:\n{\n  "conversationId": "${GRANDCHILD_ID}"\n}`
      }
    ])

    const seededTail = emptyFileTail()
    await seedFileTailAtEnd(transcriptPath, seededTail)

    const roster = new AntigravityChildRoster(ROOT_ID)
    roster.seedRetired(CHILD_ID, 'Teamwork', seededTail)
    const reopened = roster.reopenSubagent(CHILD_ID)!
    roster.resetForWork(reopened)

    const emitted: unknown[] = []
    const emitter = createAntigravityChildTranscriptEmitter({
      brainDir,
      providerSessionId: ROOT_ID,
      roster,
      emit: (_method, params) => emitted.push(params),
      isDisposed: () => false,
      isPaused: () => false
    })

    // Append a progress reply after the seeded cursor while the pre-cursor grandchild is still open.
    await writeFile(
      transcriptPath,
      `${JSON.stringify({
        step_index: 3,
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        content: 'Progress update while grandchild runs.'
      })}\n`,
      { flag: 'a' }
    )
    reopened.repliedToParent = true
    reopened.needsPostReplyDrain = true

    await emitter.pollChildTranscript(reopened)
    expect(reopened.state).toBe('working')
    expect(hasOpenAntigravityChildDependents(reopened.dependents)).toBe(true)
    expect(JSON.stringify(emitted)).not.toContain('Old output that must not replay')

    // Grandchild finishes (SYSTEM_MESSAGE wakes the child with turnEnded=false), then final reply settles it.
    await writeFile(
      transcriptPath,
      `${[
        JSON.stringify({
          step_index: 4,
          type: 'SYSTEM_MESSAGE',
          status: 'DONE',
          content: `[Message] sender=system content=Subagent ${GRANDCHILD_ID} has gone idle.`
        }),
        JSON.stringify({
          step_index: 5,
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          content: 'All nested work finished.'
        })
      ].join('\n')}\n`,
      { flag: 'a' }
    )

    await emitter.pollChildTranscript(reopened)
    expect(reopened.state).toBe('completed')
  })

  it('preserves a partial transcript line split across the seeded hydration boundary', async () => {
    const brainDir = await mkdtemp(join(tmpdir(), 'orca-agy-split-'))
    tempDirs.push(brainDir)

    const splitLine = JSON.stringify({
      step_index: 2,
      type: 'GENERIC',
      status: 'DONE',
      content: `Created the following subagent:\n{\n  "conversationId": "${GRANDCHILD_ID}"\n}`
    })
    const half = Math.floor(splitLine.length / 2)
    const transcriptPath = antigravityTranscriptPath(brainDir, CHILD_ID)
    await mkdir(dirname(transcriptPath), { recursive: true })
    await writeFile(transcriptPath, splitLine.slice(0, half), 'utf8')

    const seededTail = emptyFileTail()
    await seedFileTailAtEnd(transcriptPath, seededTail)

    const roster = new AntigravityChildRoster(ROOT_ID)
    roster.seedRetired(CHILD_ID, 'Teamwork', seededTail)
    const reopened = roster.reopenSubagent(CHILD_ID)!
    roster.resetForWork(reopened)

    const emitter = createAntigravityChildTranscriptEmitter({
      brainDir,
      providerSessionId: ROOT_ID,
      roster,
      emit: () => {},
      isDisposed: () => false,
      isPaused: () => false
    })

    // Append the second half of the split line plus a progress reply.
    await writeFile(
      transcriptPath,
      `${splitLine.slice(half)}\n${JSON.stringify({
        step_index: 3,
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        content: 'Progress reply'
      })}\n`,
      { flag: 'a' }
    )
    reopened.repliedToParent = true
    reopened.needsPostReplyDrain = true

    await emitter.pollChildTranscript(reopened)
    expect(reopened.state).toBe('working')
    expect(reopened.dependents.nestedSubagents.has(GRANDCHILD_ID)).toBe(true)
  })
})
