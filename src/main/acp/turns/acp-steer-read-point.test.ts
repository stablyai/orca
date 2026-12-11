import { describe, expect, it } from 'vitest'
import type { SessionUpdate } from '../generated/acp-protocol.generated'
import { AcpSteerReadPoint } from './acp-steer-read-point'

const text = (value: string): SessionUpdate => ({
  sessionUpdate: 'agent_message_chunk',
  content: { type: 'text', text: value }
})
const thought = (value: string): SessionUpdate => ({
  sessionUpdate: 'agent_thought_chunk',
  content: { type: 'text', text: value }
})
const usage: SessionUpdate = { sessionUpdate: 'usage_update', used: 1_000, size: 1_048_576 }
const call = (toolCallId: string): SessionUpdate => ({
  sessionUpdate: 'tool_call',
  toolCallId,
  title: 'Run ls',
  status: 'in_progress'
})
/** A late patch of a call: no status, or still in progress. */
const patch = (toolCallId: string, status?: 'in_progress'): SessionUpdate => ({
  sessionUpdate: 'tool_call_update',
  toolCallId,
  ...(status ? { status } : {})
})
const done = (toolCallId: string): SessionUpdate => ({
  sessionUpdate: 'tool_call_update',
  toolCallId,
  status: 'completed'
})

/** One prompt whose steer chain promotes `groups` groups, each read at a tool call of its own,
 *  while one background call keeps running throughout. Thoughts, not text: a steer sent right
 *  after text is read at once and never waits for a call. */
function promote(groups: number): AcpSteerReadPoint {
  const point = new AcpSteerReadPoint()
  point.promptStarted()
  point.observe(thought('Starting.'))
  point.observe(call('background'))
  for (let group = 0; group < groups; group++) {
    point.observe(thought('Working.'))
    point.observe(usage)
    point.steerSent(true)
    // A late patch of the last group's ended call neither counts nor releases the steer.
    expect(point.observe(patch(`call-${group - 1}`))).toBe(false)
    expect(point.observe(patch(`call-${group - 1}`, 'in_progress'))).toBe(false)
    expect(point.reached).toBe(false)
    expect(point.observe(call(`call-${group}`))).toBe(true)
    point.observe(done(`call-${group}`))
    point.cleared()
  }
  return point
}

describe('the tool calls a read point remembers', () => {
  it('stay the calls still running, however many groups a prompt promotes', () => {
    expect(promote(20).runningCalls).toBe(1)
    expect(promote(200).runningCalls).toBe(1)
  })

  it('a late completion of a call from an earlier prompt is not the next step', () => {
    const point = new AcpSteerReadPoint()
    point.promptStarted()
    point.observe(call('old'))
    point.observe(done('old'))
    point.promptStarted()
    point.observe(thought('Reading.'))
    point.observe(usage)
    point.steerSent(true)
    expect(point.observe(done('old'))).toBe(false)
    expect(point.reached).toBe(false)
    expect(point.observe(text('Answer.'))).toBe(true)
  })

  it('an Antigravity plan with steps is output, an empty one is not', () => {
    const point = new AcpSteerReadPoint()
    point.promptStarted()
    point.observe(thought('Planning.'))
    point.observe(usage)
    point.steerSent(true)
    const empty: SessionUpdate = {
      sessionUpdate: 'plan_update',
      plan: { type: 'items', planId: 'p', entries: [] }
    }
    const steps: SessionUpdate = {
      sessionUpdate: 'plan_update',
      plan: {
        type: 'items',
        planId: 'p',
        entries: [{ content: 'Build', priority: 'high', status: 'pending' }]
      }
    }
    expect(point.observe(empty)).toBe(false)
    expect(point.observe(steps)).toBe(true)
  })

  it('a thought after the text means a steer sent later waits for the next output', () => {
    const point = new AcpSteerReadPoint()
    point.promptStarted()
    point.observe(text('Answer.'))
    point.observe(usage)
    point.observe(thought('More.'))
    point.observe(usage)
    point.steerSent(true)
    expect(point.reached).toBe(false)
    expect(point.observe(text('Reading it.'))).toBe(true)
  })

  it('a usage report with no output since the last closes no step', () => {
    const point = new AcpSteerReadPoint()
    point.promptStarted()
    // A session's first prompt reports usage before it runs: the step in progress still predates.
    point.observe(usage)
    point.steerSent(true)
    point.observe(thought('Working.'))
    expect(point.reached).toBe(false)
    point.observe(usage)
    // After the wait, another report with nothing new neither releases the steer nor moves it.
    expect(point.observe(usage)).toBe(false)
    expect(point.reached).toBe(false)
    expect(point.observe(thought('Reading it.'))).toBe(true)
  })

  it('a steer sent right after the text is read at once', () => {
    const point = new AcpSteerReadPoint()
    point.promptStarted()
    point.observe(thought('First.'))
    point.observe(text('Answer.'))
    point.observe(usage)
    point.steerSent(true)
    expect(point.reached).toBe(true)
  })
})
