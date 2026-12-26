import { describe, expect, it } from 'vitest'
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

function edges(frames: Record<string, unknown>[], ownerOf?: (toolUseId: string) => string | null) {
  const journal = createClaudeJournalTranslator({
    sink: { appendItem: () => {}, appendTombstone: () => {}, publish: () => {} }
  })
  const decoder = new ClaudeChildWorkDecoder(journal.taskInvocations)
  return frames.flatMap((message) => {
    decoder.observe(message, ownerOf)
    journal.handle({ type: 'message', sessionId: 'orca', observedAt: 1_000, message })
    return decoder.drain(1_000)
  })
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
    const frames = edges([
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
