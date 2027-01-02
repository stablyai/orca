import { describe, expect, it } from 'vitest'
import { backgroundTaskBlocks } from '#shared/native-chat/input/task-lists/native-chat-background-task-row'
import type { NativeChatBackgroundTaskBlock } from '#shared/native-chat/native-chat-types'
import { ClaudeChildWorkDecoder } from './claude-child-work-decoder'
import { createClaudeJournalTranslator } from '../structured/journal/claude-structured-journal-translation'

const bashCall = {
  type: 'assistant',
  uuid: 'a1',
  message: {
    role: 'assistant',
    content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'make test' } }]
  }
}
const bashStarted = {
  type: 'system',
  subtype: 'task_started',
  task_id: 'bash-1',
  tool_use_id: 'toolu_1',
  description: 'make test',
  task_type: 'local_bash',
  is_backgrounded: false,
  session_id: 'session-1'
}

const turnResult = { type: 'result', subtype: 'success', session_id: 'session-1' }

const answered = (id: string, extra: Record<string, unknown> = {}) => ({
  type: 'user',
  uuid: `answer-${id}`,
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] },
  ...extra
})

function replay(frames: Record<string, unknown>[]) {
  const tasks: NativeChatBackgroundTaskBlock[] = []
  const journal = createClaudeJournalTranslator({
    sink: {
      appendItem: (_, body) => {
        if (body.kind === 'message') {
          tasks.push(...backgroundTaskBlocks(body.blocks))
        }
      },
      appendTombstone: () => {},
      publish: () => {}
    }
  })
  const decoder = new ClaudeChildWorkDecoder(journal.taskInvocations)
  const events = frames.flatMap((frame) => {
    const message = { session_id: 'session-1', ...frame }
    decoder.observe(message)
    journal.handle({ type: 'message', sessionId: 'orca', observedAt: 1_000, message })
    return decoder.drain(1_000)
  })
  journal.dispose()
  return { events, tasks }
}

function edges(frames: Record<string, unknown>[]) {
  return replay(frames).events
}

// Frames Claude Code 2.1.332 emitted over stream-json (ids kept, output paths dropped).
describe('captured Claude command frames', () => {
  const call = (id: string) => ({
    type: 'assistant',
    uuid: `call-${id}`,
    message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: {} }] }
  })
  const result = (id: string, content: string) => ({
    type: 'user',
    uuid: `result-${id}`,
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] }
  })

  it('a command that outruns its timeout moves to the background before its tool call returns', () => {
    const tool = 'toolu_01DTp3R9nkkmC55eJ5UqzRj4'
    const run = '0mwycl6ur-dd13ddb3'
    const description = 'Sleep 45 seconds then print finished'
    const { events: frames, tasks } = replay([
      call(tool),
      {
        type: 'system',
        subtype: 'task_started',
        task_id: 'b7do1935w',
        run_id: run,
        tool_use_id: tool,
        description,
        is_backgrounded: false,
        task_type: 'local_bash'
      },
      {
        type: 'system',
        subtype: 'background_tasks_changed',
        tasks: [{ task_id: 'b7do1935w', run_id: run, task_type: 'local_bash', description }]
      },
      {
        type: 'system',
        subtype: 'task_updated',
        task_id: 'b7do1935w',
        run_id: run,
        patch: { is_backgrounded: true }
      },
      result(
        tool,
        'Command did not complete within its 5s timeout and was moved to the background'
      ),
      turnResult,
      {
        type: 'system',
        subtype: 'task_updated',
        task_id: 'b7do1935w',
        run_id: run,
        patch: { status: 'completed', end_time: 1795745681214 }
      },
      {
        type: 'system',
        subtype: 'task_notification',
        task_id: 'b7do1935w',
        run_id: run,
        tool_use_id: tool,
        status: 'completed',
        summary: `Background command "${description}" completed (exit code 0)`
      },
      { type: 'system', subtype: 'background_tasks_changed', tasks: [] }
    ])
    // A supervisor must still see the command between the tool receipt and its actual result.
    expect(tasks[0]).toMatchObject({ state: 'working', parentToolUseId: tool })
    expect(tasks.at(-1)).toMatchObject({ state: 'done', parentToolUseId: tool })
    const live = frames.flatMap((edge) => (edge.type === 'live' ? [edge.child] : []))
    expect(live[0]).toMatchObject({ residency: 'foreground' })
    // The roster alone already moves it, before the patch says so.
    expect(live[1]).toMatchObject({ residency: 'background', state: 'working', stoppable: true })
    expect(live.every((child) => child.state !== 'unverifiable')).toBe(true)
    // The completed patch and the notification each end it; admission keeps the first.
    const ended = frames.filter((edge) => edge.type === 'ended')
    expect(ended.length).toBeGreaterThan(0)
    expect(ended.every((edge) => edge.type === 'ended' && edge.outcome === 'succeeded')).toBe(true)
  })

  it('keeps an unreadable notification final when Claude replays an earlier success', () => {
    const task = { type: 'system', task_id: 'bash-1', tool_use_id: 'toolu_1' }
    const patch = { ...task, subtype: 'task_updated', patch: { status: 'completed' } }
    const { tasks } = replay([
      bashCall,
      { ...bashStarted, is_backgrounded: true },
      answered('toolu_1'),
      patch,
      { ...task, subtype: 'task_notification', status: 'unknown' },
      patch
    ])
    expect(tasks.at(-1)).toMatchObject({ parentToolUseId: 'toolu_1', state: 'unverifiable' })
  })

  it('keeps an old completion from hiding a failed write after Claude reuses a task ID', () => {
    const task = { type: 'system', task_id: 'reused' }
    const start = { ...task, subtype: 'task_started', task_type: 'local_bash' }
    const done = { ...task, subtype: 'task_notification', run_id: 'first', status: 'completed' }
    const { tasks } = replay([
      call('old'),
      { ...start, run_id: 'first', tool_use_id: 'old', is_backgrounded: true },
      result('old', 'Started'),
      { ...done, tool_use_id: 'old' },
      call('write'),
      { ...start, run_id: 'second', tool_use_id: 'write', is_backgrounded: false },
      // Losing the first run from a replayed list must not end the foreground write.
      {
        type: 'system',
        subtype: 'background_tasks_changed',
        tasks: [{ task_id: 'reused', run_id: 'first', task_type: 'local_bash' }]
      },
      { type: 'system', subtype: 'background_tasks_changed', tasks: [] },
      { ...task, subtype: 'task_updated', run_id: 'second', patch: { is_backgrounded: true } },
      result('write', 'Started'),
      done,
      { type: 'system', subtype: 'task_notification', tool_use_id: 'old', status: 'completed' },
      {
        ...task,
        subtype: 'task_notification',
        run_id: 'second',
        tool_use_id: 'write',
        status: 'failed'
      }
    ])
    expect(tasks.at(-1)).toMatchObject({ parentToolUseId: 'write', state: 'blocked' })
    expect(tasks.some((row) => row.parentToolUseId === 'write' && row.state === 'done')).toBe(false)
  })
})

describe('a foreground command that outlives its own call', () => {
  const lastLive = (frames: ReturnType<typeof edges>) =>
    frames.flatMap((edge) => (edge.type === 'live' ? [edge.child] : [])).at(-1)
  const lostEnd = [bashCall, bashStarted, answered('toolu_1'), turnResult]

  it('is surfaced as unverified background work once its answered turn ends', () => {
    const frames = edges(lostEnd)
    expect(frames.filter((edge) => edge.type === 'ended')).toEqual([])
    expect(lastLive(frames)).toMatchObject({
      kind: 'command',
      residency: 'background',
      state: 'unverifiable',
      stoppable: true
    })
  })

  describe('owned by a subagent', () => {
    const agentCall = {
      type: 'assistant',
      uuid: 'a0',
      message: {
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'toolu_agent', name: 'Agent', input: {} }]
      }
    }
    const agentStarted = {
      type: 'system',
      subtype: 'task_started',
      task_id: 'agent-1',
      tool_use_id: 'toolu_agent',
      description: 'Explore',
      task_type: 'local_agent',
      is_backgrounded: true,
      session_id: 'session-1'
    }
    const agentEnded = {
      type: 'system',
      subtype: 'task_notification',
      task_id: 'agent-1',
      status: 'completed',
      session_id: 'session-1'
    }
    const owned = { ...bashStarted, task_id: 'bash-owned', tool_use_id: 'toolu_owned' }

    const ownedById = { ...owned, parent_task_id: 'agent-1' }
    const ownedState = (frames: ReturnType<typeof edges>) =>
      frames
        .flatMap((edge) =>
          edge.type === 'live' && edge.child.handle.id === 'bash-owned' ? [edge.child] : []
        )
        .at(-1)

    it('waits for a background subagent’s notification, not its earlier terminal patch', () => {
      const terminalPatch = {
        type: 'system',
        subtype: 'task_updated',
        task_id: 'agent-1',
        patch: { status: 'completed' },
        session_id: 'session-1'
      }
      expect(ownedState(edges([agentCall, agentStarted, ownedById, terminalPatch]))).toMatchObject({
        residency: 'foreground',
        state: 'working'
      })
      expect(
        ownedState(edges([agentCall, agentStarted, ownedById, terminalPatch, agentEnded]))
      ).toMatchObject({ residency: 'background', state: 'unverifiable' })
    })
  })
})
