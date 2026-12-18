import { describe, expect, it } from 'vitest'
import { readProviderRelayDetachPolicy } from '../../../daemon/provider-relay/provider-relay-detach-policy'
import {
  ProviderRelayOpenWork,
  ProviderRelayWorkReader
} from '../../../daemon/provider-relay/provider-relay-work-markers'
import { PiRpcContextUsage } from '../rpc-context-usage'
import { PiRpcMessages } from '../rpc-messages'
import { piRelayAckFloor } from './pi-relay-ack-floor'
import { PI_RELAY_WORK_MARKERS, piRelayOpenWork } from './pi-relay-markers'

const line = (value: unknown): string => JSON.stringify(value)

describe('Pi relay ack floor and stable message identity', () => {
  it('holds message_start and tool_execution_start until passed and replays into one message and diff row', () => {
    const floor = piRelayAckFloor()
    const ts = 1_791_281_821_988
    const patch = '--- src/a.ts\n+++ src/a.ts\n@@ -1,1 +1,1 @@\n-a\n+b\n'
    const frames = [
      { type: 'agent_start' },
      { type: 'message_start', message: { role: 'assistant', content: [], timestamp: ts } },
      {
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'Hello ' }
      },
      {
        type: 'tool_execution_start',
        toolCallId: 'tc-edit-1',
        toolName: 'edit',
        args: { path: 'src/a.ts', edits: [{ oldText: 'a', newText: 'b' }] }
      },
      {
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'world!' }
      },
      {
        type: 'message_update',
        assistantMessageEvent: { type: 'text_end', contentIndex: 0, content: 'Hello world!' }
      },
      {
        type: 'message_end',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'Hello world!' }],
          timestamp: ts
        }
      },
      {
        type: 'tool_execution_end',
        toolCallId: 'tc-edit-1',
        toolName: 'edit',
        result: { content: [{ type: 'text', text: 'Edited' }], details: { patch } }
      },
      { type: 'agent_end', messages: [] }
    ]

    // App 1 receives through seq 4 (mid-message, mid-tool) and observes seq 7 (message_end) ahead of the reader.
    const app1 = new PiRpcMessages('gen-1', new PiRpcContextUsage())
    let app1MessageId: string | undefined
    for (let i = 0; i < 4; i += 1) {
      floor.observe(i + 1, line(frames[i]))
      const f = frames[i]
      if (f.type.startsWith('message_')) {
        const emitted = app1.message(f, i + 1).events
        const delta = emitted.find((e) => e.type === 'text.delta')
        if (delta && delta.type === 'text.delta' && 'id' in delta.item) {
          app1MessageId = delta.item.id
        }
      } else if (f.type.startsWith('tool_execution_')) {
        app1.tool(f)
      }
    }
    expect(app1MessageId).toBe(`message:ts:${ts}:0:assistant`)
    expect(floor.floor(4)).toBe(2)

    // Pushing message_end (seq 7) and tool_execution_end (seq 8) ahead of a paused reader still holds through seq 4.
    for (let i = 4; i < frames.length; i += 1) {
      floor.observe(i + 1, line(frames[i]))
    }
    expect(floor.floor(4)).toBe(2)
    expect(floor.floor(6)).toBe(2)
    // Once the reader passes message_end (seq 7), the floor advances to tool_execution_start (seq 4).
    expect(floor.floor(7)).toBe(4)
    // Once the reader passes tool_execution_end (seq 8), nothing remains open.
    expect(floor.floor(8)).toBe(null)

    // App 2 replays from floor(4) = seq 2 and rebuilds the exact same message row id and edit diff row.
    const app2 = new PiRpcMessages('gen-2', new PiRpcContextUsage())
    const textIds = new Set<string>()
    let closedTool: unknown
    for (let i = 1; i < frames.length; i += 1) {
      const f = frames[i]
      if (f.type.startsWith('message_')) {
        for (const ev of app2.message(f, i + 1).events) {
          if ((ev.type === 'text.delta' || ev.type === 'text.close') && 'id' in ev.item) {
            textIds.add(ev.item.id)
          }
        }
      } else if (f.type.startsWith('tool_execution_')) {
        const events = app2.tool(f)
        if (f.type === 'tool_execution_end') {
          closedTool = events[0]
        }
      }
    }
    expect([...textIds]).toEqual([app1MessageId])
    expect(closedTool).toMatchObject({
      type: 'item.close',
      item: 'tool:tc-edit-1',
      body: { kind: 'diff', path: 'src/a.ts', patch: { head: patch, truncated: false } }
    })
  })

  it('drops released starts and sweeps unclosed items only after agent_end is passed', () => {
    const floor = piRelayAckFloor()
    floor.observe(1, line({ type: 'message_start', message: { role: 'assistant', content: [] } }))
    floor.observe(2, line({ type: 'tool_execution_start', toolCallId: 't1', toolName: 'bash' }))
    floor.observe(3, line({ type: 'tool_execution_start', toolCallId: 't2', toolName: 'bash' }))
    expect(floor.floor(3)).toBe(1)

    floor.released?.(2)
    expect(floor.floor(3)).toBe(3)

    floor.observe(4, line({ type: 'agent_end', messages: [] }))
    expect(floor.floor(3)).toBe(3)
    expect(floor.floor(4)).toBe(null)
  })

  it('preserves early closed spans near a paused reader when more than 256 later spans close', () => {
    const floor = piRelayAckFloor()
    floor.observe(1, line({ type: 'tool_execution_start', toolCallId: 'early', toolName: 'edit' }))
    floor.observe(3, line({ type: 'tool_execution_end', toolCallId: 'early', toolName: 'edit' }))
    for (let i = 0; i < 300; i += 1) {
      const start = 10 + i * 2
      floor.observe(
        start,
        line({ type: 'message_start', message: { role: 'assistant', content: [] } })
      )
      floor.observe(
        start + 1,
        line({ type: 'message_end', message: { role: 'assistant', content: [] } })
      )
    }
    expect(floor.floor(2)).toBe(1)
    expect(floor.floor(3)).toBe(null)
    expect(floor.floor(10)).toBe(10)
    // Partial release across merged tail spans retains protection for spans starting after released seq.
    floor.released?.(520)
    expect(floor.floor(608)).toBe(521)
    expect(floor.floor(700)).toBe(null)
  })
})

describe('Pi relay work markers and v72 JSON-string setStatus rosters', () => {
  const statusLine = (statusKey: string, statusText?: unknown): string =>
    line({
      type: 'extension_ui_request',
      id: 'st-1',
      method: 'setStatus',
      statusKey,
      ...(statusText !== undefined ? { statusText } : {})
    })

  it('tracks turns and subagent/command setStatus rosters, handling clear, malformed and >256 KiB payloads', () => {
    const policy = readProviderRelayDetachPolicy({
      idleStopMs: 60_000,
      markers: PI_RELAY_WORK_MARKERS.markers,
      open: piRelayOpenWork({ turnRunning: true, subagents: ['sub-0'], commands: [] })
    })
    expect(policy).not.toBeNull()
    const reader = new ProviderRelayWorkReader(policy!.markers)
    const work = new ProviderRelayOpenWork(policy!.open ?? {})
    const feed = (raw: string): boolean => {
      for (const change of reader.read(raw)) {
        work.apply(change)
      }
      return work.busy
    }

    expect(work.busy).toBe(true)
    // Ending the turn while sub-0 is still live keeps the agent busy.
    expect(feed(line({ type: 'agent_end', messages: [] }))).toBe(true)
    // Real Pi setStatus shape updating subagents to empty ends sub-0.
    expect(feed(statusLine('orca-subagents', JSON.stringify({ subagents: [] })))).toBe(false)

    // Command-only prompt sends no agent_start and opens no turn.
    expect(
      feed(
        line({
          type: 'response',
          command: 'prompt',
          success: true,
          data: { disposition: 'handled' }
        })
      )
    ).toBe(false)

    // agent_start / agent_end cycle.
    expect(feed(line({ type: 'agent_start' }))).toBe(true)
    expect(feed(line({ type: 'agent_end', messages: [] }))).toBe(false)

    // Real Pi setStatus wire shapes for both channels.
    expect(
      feed(
        statusLine(
          'orca-subagents',
          JSON.stringify({ subagents: [{ id: 'sub-1', state: 'working' }] })
        )
      )
    ).toBe(true)
    expect(
      feed(
        statusLine(
          'orca-background-commands',
          JSON.stringify({ commands: [{ id: 'proc-1', state: 'working' }] })
        )
      )
    ).toBe(true)

    // Malformed JSON and >256 KiB statusText are ignored and preserve the previous roster.
    for (const bad of [
      '{not json',
      'null',
      '[]',
      '123',
      JSON.stringify({ subagents: 'not-an-array' }),
      'x'.repeat(256 * 1024 + 1)
    ]) {
      expect(feed(statusLine('orca-subagents', bad))).toBe(true)
    }

    // Omitted, null, and empty statusText clear the channel's roster.
    expect(feed(statusLine('orca-subagents'))).toBe(true) // proc-1 still live
    expect(feed(statusLine('orca-background-commands', null))).toBe(false)

    expect(
      feed(
        statusLine(
          'orca-background-commands',
          JSON.stringify({ commands: [{ id: 'proc-2', state: 'working' }] })
        )
      )
    ).toBe(true)
    expect(feed(statusLine('orca-background-commands', ''))).toBe(false)
  })
})
