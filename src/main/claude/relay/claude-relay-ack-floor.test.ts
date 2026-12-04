import { describe, expect, it } from 'vitest'
import { claudeRelayAckFloor } from './claude-relay-ack-floor'

const frame = (value: unknown) => JSON.stringify(value)
const stream = (type: string, parent: string | null = null) =>
  frame({ type: 'stream_event', event: { type }, session_id: 's', parent_tool_use_id: parent })
const toolUse = (id: string, parent: string | null = null) =>
  frame({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', id, name: 'Bash' }] },
    session_id: 's',
    parent_tool_use_id: parent
  })
const toolResult = (id: string) =>
  frame({
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: id }] },
    session_id: 's'
  })

// A reattach replays from the floor, so the new app rebuilds each open item on its own row.
describe('Claude relay ack floor', () => {
  it('holds a streamed message until its stop, though each block ends before it', () => {
    const floor = claudeRelayAckFloor()
    floor.observe(1, frame({ type: 'system', subtype: 'init', session_id: 's' }))
    expect(floor.floor()).toBe(null)
    floor.observe(2, stream('message_start'))
    floor.observe(3, stream('content_block_delta'))
    // The CLI sends each block's final frame before the message ends (thinking, then text).
    floor.observe(4, frame({ type: 'assistant', session_id: 's', parent_tool_use_id: null }))
    floor.observe(5, stream('content_block_delta'))
    expect(floor.floor()).toBe(2)
    floor.observe(6, stream('message_stop'))
    expect(floor.floor()).toBe(null)
  })

  it('holds a tool call from its message start until its result', () => {
    const floor = claudeRelayAckFloor()
    floor.observe(1, stream('message_start'))
    floor.observe(2, toolUse('t1'))
    floor.observe(3, stream('message_stop'))
    expect(floor.floor()).toBe(1)
    floor.observe(4, toolResult('t1'))
    expect(floor.floor()).toBe(null)
  })

  it("never replays a turn's end for a stream that crossed it and stopped before the reader passed it", () => {
    const floor = claudeRelayAckFloor()
    floor.observe(1, stream('message_start', 'agent-1'))
    floor.observe(2, frame({ type: 'result', session_id: 's' }))
    floor.observe(3, stream('message_start'))
    floor.observe(6, stream('message_stop', 'agent-1'))
    // The reader is at 5: the result is past, the subagent's stop is not.
    expect(floor.floor(5)).toBe(3)
  })

  it("keeps a background subagent's open call past the turn's end, never replaying that end", () => {
    const floor = claudeRelayAckFloor()
    floor.observe(
      1,
      frame({ type: 'system', subtype: 'task_started', task_id: 'k', tool_use_id: 'agent-1' })
    )
    floor.observe(
      2,
      frame({
        type: 'system',
        subtype: 'task_updated',
        task_id: 'k',
        patch: { is_backgrounded: true }
      })
    )
    floor.observe(3, toolUse('t2', 'agent-1'))
    floor.observe(4, toolResult('agent-1'))
    expect(floor.floor()).toBe(3)
    // The turn's end is saved: a replay starting before it would settle the next turn with it.
    floor.observe(5, frame({ type: 'result', session_id: 's' }))
    expect(floor.floor()).toBe(6)
    expect(floor.tookCut?.()).toBe(false)
    floor.observe(
      6,
      frame({
        type: 'system',
        subtype: 'task_notification',
        task_id: 'k',
        tool_use_id: 'agent-1',
        session_id: 's'
      })
    )
    expect(floor.floor()).toBe(null)
  })

  it("ends a foreground subagent's open calls with its launching call's result", () => {
    const floor = claudeRelayAckFloor()
    floor.observe(1, toolUse('t3', 'agent-2'))
    expect(floor.floor()).toBe(1)
    floor.observe(2, toolResult('agent-2'))
    expect(floor.floor()).toBe(null)
  })

  it("reports a cut once when a turn's end lifts the floor past a streaming subagent message", () => {
    const floor = claudeRelayAckFloor()
    floor.observe(1, stream('message_start', 'agent-1'))
    floor.observe(2, frame({ type: 'result', session_id: 's' }))
    expect(floor.floor()).toBe(3)
    expect(floor.tookCut?.()).toBe(true)
    expect(floor.tookCut?.()).toBe(false)
  })

  it('lets go of items a cap release dropped, so a newer open message holds the floor', () => {
    const floor = claudeRelayAckFloor()
    floor.observe(1, toolUse('t1'))
    floor.observe(2, stream('message_start', 'agent-1'))
    expect(floor.floor()).toBe(1)
    floor.released?.(1)
    expect(floor.floor()).toBe(2)
  })

  it('reports every ack as a cut while a message a cap release dropped still streams', () => {
    const floor = claudeRelayAckFloor()
    floor.observe(1, stream('message_start'))
    floor.released?.(1)
    expect(floor.tookCut?.()).toBe(true)
    expect(floor.tookCut?.()).toBe(true)
    floor.observe(2, stream('message_stop'))
    expect(floor.tookCut?.()).toBe(false)
  })

  it("keeps a stopped message's start until the reader is past its stop", () => {
    const floor = claudeRelayAckFloor()
    floor.observe(1, stream('message_start'))
    floor.observe(2, stream('message_stop'))
    expect(floor.floor(1)).toBe(1)
    expect(floor.floor(2)).toBe(null)
  })

  it('keeps a partly read message held while the reader-ahead stops a later one', () => {
    const floor = claudeRelayAckFloor()
    floor.observe(1, stream('message_start'))
    floor.observe(3, stream('message_stop'))
    floor.observe(4, stream('message_start'))
    floor.observe(6, stream('message_stop'))
    expect(floor.floor(2)).toBe(1)
    expect(floor.floor(5)).toBe(4)
    expect(floor.floor(6)).toBe(null)
  })

  it('holds the ack floor at active command_lifecycle within a turn, lifts at root result, and clears on control_response cancel', () => {
    const floor = claudeRelayAckFloor()
    // Queued command during a running turn holds the floor until settled or lifted by root result.
    floor.observe(10, frame({ type: 'command_lifecycle', command_uuid: 'cmd-1', state: 'queued' }))
    expect(floor.floor(15)).toBe(10)
    // A saved root result must lift commands so replay never restarts before a saved turn's result.
    floor.observe(20, frame({ type: 'result', session_id: 's', user_message_uuid: 'other-cmd' }))
    expect(floor.floor(20)).toBe(null)

    // Started command after a root result holds the floor until echo or idle.
    floor.observe(30, frame({ type: 'command_lifecycle', command_uuid: 'cmd-1', state: 'started' }))
    expect(floor.floor(30)).toBe(30)
    floor.observe(40, frame({ type: 'user', uuid: 'cmd-1', session_id: 's' }))
    expect(floor.floor(35)).toBe(30)
    expect(floor.floor(40)).toBe(null)

    // control_response interrupt cancellation releases queued commands without pinning keepFrom.
    floor.observe(45, frame({ type: 'command_lifecycle', command_uuid: 'cmd-c', state: 'queued' }))
    expect(floor.floor(45)).toBe(45)
    floor.observe(
      46,
      frame({
        type: 'control_response',
        response: { subtype: 'success', response: { cancelled: ['cmd-c'], still_queued: [] } }
      })
    )
    expect(floor.floor(46)).toBe(null)

    // Started command ended unanswered by idle releases at idle; spool release drops evicted holds.
    floor.observe(50, frame({ type: 'command_lifecycle', command_uuid: 'cmd-2', state: 'started' }))
    floor.observe(
      55,
      frame({ type: 'system', subtype: 'session_state_changed', state: 'idle', session_id: 's' })
    )
    expect(floor.floor(54)).toBe(50)
    expect(floor.floor(55)).toBe(null)

    floor.observe(60, frame({ type: 'command_lifecycle', command_uuid: 'cmd-3', state: 'queued' }))
    expect(floor.floor(60)).toBe(60)
    floor.released?.(60)
    expect(floor.floor(60)).toBe(null)
  })
})
