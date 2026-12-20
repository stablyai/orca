import { describe, expect, it } from 'vitest'
import { AGENT_CHILD_WORK_LAST_MESSAGE_MAX_LENGTH } from '../../../shared/agent-status/child-work/agent-status-child-work'
import { OPENCODE_ACP_DIALECT } from '../acp-dialects/opencode-dialect'
import { acpChildSessionEnded } from '../process/acp-session-update-fields'
import { AcpTimelineTranslator } from './acp-timeline-translator'

const child = { rootSessionId: 'root', childSessionId: 'child', parentSessionId: 'root' }

describe('OpenCode child sessions', () => {
  it('ends a failed child with its error as the last message', () => {
    const lane = new AcpTimelineTranslator({ sessionId: 'root', dialect: OPENCODE_ACP_DIALECT })
    lane.openPrompt('prompt-1', 1)
    const report = (params: Record<string, unknown>, at: number): void => {
      lane.notification('opencode/session/child_update', { ...child, ...params }, at)
    }
    report({ type: 'status', status: 'created' }, 2)
    report({ type: 'status', status: 'running' }, 3)
    report(
      {
        type: 'status',
        status: 'failed',
        error: {
          type: 'provider.rate-limit',
          message: 'Rate limit reached;\ntry again.',
          status: 429
        }
      },
      4
    )
    expect(lane.subagents.drainEvidence().filter((e) => e.type === 'ended')).toEqual([
      expect.objectContaining({ outcome: 'failed', lastMessage: 'Rate limit reached; try again.' })
    ])
  })

  // Recorded in opencode-v2-subagent-rerun.jsonl: OpenCode reruns one child session under the same id.
  it("ends each run with that run's own reply, never an earlier run's", () => {
    const lane = new AcpTimelineTranslator({ sessionId: 'root', dialect: OPENCODE_ACP_DIALECT })
    lane.openPrompt('prompt-1', 1)
    const report = (params: Record<string, unknown>, at: number): void => {
      lane.notification('opencode/session/child_update', { ...child, ...params }, at)
    }
    const says = (messageId: string, text: string, at: number): void => {
      report(
        {
          type: 'update',
          update: {
            sessionUpdate: 'agent_message_chunk',
            messageId,
            content: { type: 'text', text }
          }
        },
        at
      )
    }
    const tool = (toolCallId: string, at: number): void => {
      report(
        {
          type: 'update',
          update: { sessionUpdate: 'tool_call', toolCallId, title: 'sleep', status: 'pending' }
        },
        at
      )
    }
    report({ type: 'status', status: 'created' }, 2)
    report({ type: 'status', status: 'running' }, 3)
    says('msg-1', 'Checking first.', 4)
    tool('call-1', 5)
    says('msg-2', 'FIR', 6)
    says('msg-2', 'ST', 7)
    report({ type: 'status', status: 'completed' }, 8)
    report({ type: 'status', status: 'running' }, 9)
    says('msg-3', 'Looking again.', 10)
    tool('call-2', 11)
    report({ type: 'status', status: 'completed' }, 12)
    report({ type: 'status', status: 'running' }, 13)
    // One OpenCode message can continue after a tool call; its row holds both parts.
    says('msg-4', 'Checking. ', 14)
    tool('call-3', 15)
    says('msg-4', 'THIRD', 16)
    report({ type: 'status', status: 'completed' }, 17)

    const evidence = lane.subagents.drainEvidence()
    const ended = evidence.flatMap((edge) => (edge.type === 'ended' ? [edge] : []))
    expect(ended.map(({ outcome, lastMessage }) => ({ outcome, lastMessage }))).toEqual([
      { outcome: 'succeeded', lastMessage: 'FIRST' },
      { outcome: 'succeeded', lastMessage: undefined },
      { outcome: 'succeeded', lastMessage: 'Checking. THIRD' }
    ])
    // The host keys a saved reply by run, so each run needs its own handle.
    const runs = ended.map((edge) => edge.handle.runId)
    expect(new Set(runs).size).toBe(3)
    expect(runs).not.toContain(undefined)

    // A reattached lane that sees no start must not claim a new run for a child that already ended.
    const reattached = new AcpTimelineTranslator({
      sessionId: 'root',
      dialect: OPENCODE_ACP_DIALECT
    })
    reattached.openPrompt('prompt-2', 20)
    reattached.notification(
      'opencode/session/child_update',
      {
        ...child,
        type: 'update',
        update: { sessionUpdate: 'tool_call', toolCallId: 'late', title: 'x' }
      },
      21
    )
    const late = reattached.subagents.drainEvidence()
    expect(late.map((edge) => (edge.type === 'live' ? edge.child.handle.runId : 'other'))).toEqual([
      undefined
    ])
  })

  it('caps a streamed reply without splitting an emoji or refilling past it', () => {
    const lane = new AcpTimelineTranslator({ sessionId: 'root', dialect: OPENCODE_ACP_DIALECT })
    lane.openPrompt('prompt-1', 1)
    const report = (params: Record<string, unknown>, at: number): void => {
      lane.notification('opencode/session/child_update', { ...child, ...params }, at)
    }
    const says = (text: string, at: number): void => {
      report(
        {
          type: 'update',
          update: {
            sessionUpdate: 'agent_message_chunk',
            messageId: 'msg-1',
            content: { type: 'text', text }
          }
        },
        at
      )
    }
    const kept = 'a'.repeat(AGENT_CHILD_WORK_LAST_MESSAGE_MAX_LENGTH - 1)
    report({ type: 'status', status: 'created' }, 2)
    report({ type: 'status', status: 'running' }, 3)
    says(kept, 4)
    says('\u{1F600}', 5)
    says('Z tail', 6)
    report({ type: 'status', status: 'completed' }, 7)

    const ended = lane.subagents.drainEvidence().flatMap((e) => (e.type === 'ended' ? [e] : []))
    expect(ended.map(({ lastMessage }) => lastMessage)).toEqual([kept])
  })

  it('reconciles parent subagent and cancel tool results without settling running background subagents', () => {
    const lane = new AcpTimelineTranslator({ sessionId: 'root', dialect: OPENCODE_ACP_DIALECT })
    lane.openPrompt('prompt-1', 1)
    const startChild = (childSessionId: string, at: number): void => {
      lane.notification(
        'opencode/session/child_update',
        {
          rootSessionId: 'root',
          childSessionId,
          parentSessionId: 'root',
          type: 'status',
          status: 'created'
        },
        at
      )
      lane.notification(
        'opencode/session/child_update',
        {
          rootSessionId: 'root',
          childSessionId,
          parentSessionId: 'root',
          type: 'status',
          status: 'running'
        },
        at + 1
      )
    }
    const updateRoot = (update: Record<string, unknown>, at: number) =>
      lane.notification('session/update', { sessionId: 'root', update }, at)

    startChild('ses_fg', 2)
    startChild('ses_bg', 4)
    startChild('ses_cancel', 6)
    lane.notification(
      'opencode/session/child_update',
      {
        rootSessionId: 'root',
        childSessionId: 'ses_fg',
        parentSessionId: 'root',
        type: 'update',
        update: {
          sessionUpdate: 'agent_thought_chunk',
          messageId: 'fg-thought',
          content: { type: 'text', text: 'Thinking...' }
        }
      },
      7
    )
    lane.notification(
      'opencode/session/child_update',
      {
        rootSessionId: 'root',
        childSessionId: 'ses_fg',
        parentSessionId: 'root',
        type: 'update',
        update: {
          sessionUpdate: 'agent_message_chunk',
          messageId: 'fg-reply',
          content: { type: 'text', text: 'Done.' }
        }
      },
      7
    )
    lane.notification(
      'opencode/session/child_update',
      {
        rootSessionId: 'root',
        childSessionId: 'ses_cancel',
        parentSessionId: 'root',
        type: 'update',
        update: {
          sessionUpdate: 'agent_message_chunk',
          messageId: 'cancel-reply',
          content: { type: 'text', text: 'Working...' }
        }
      },
      7
    )
    lane.subagents.drainEvidence()
    expect(lane.subagents.openIds).toEqual(['ses_fg', 'ses_bg', 'ses_cancel'])
    expect(lane.children.live()).toEqual(['ses_fg', 'ses_bg', 'ses_cancel'])

    updateRoot(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_fg',
        title: 'subagent',
        status: 'in_progress'
      },
      8
    )
    const fgEvents = updateRoot(
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_fg',
        status: 'completed',
        rawOutput: { metadata: { sessionID: 'ses_fg', status: 'completed' } }
      },
      9
    )
    expect(fgEvents.filter((event) => event.type === 'text.close')).toEqual([
      expect.objectContaining({
        type: 'text.close',
        item: { id: 'message:["fg-reply","assistant"]' }
      }),
      expect.objectContaining({
        type: 'text.close',
        item: { id: 'message:["fg-thought","reasoning"]' }
      })
    ])
    expect(lane.subagents.drainEvidence()).toEqual([
      expect.objectContaining({
        type: 'ended',
        outcome: 'succeeded',
        handle: expect.objectContaining({ id: 'ses_fg' })
      })
    ])
    expect(lane.subagents.isEnded('ses_fg')).toBe(true)
    expect(lane.subagents.openIds).toEqual(['ses_bg', 'ses_cancel'])
    expect(lane.children.live()).toEqual(['ses_bg', 'ses_cancel'])

    // Duplicate knownOnly ending after settlement emits no second ended edge.
    lane.reconcileSubagent('ses_fg', 'completed', 10)
    expect(lane.subagents.drainEvidence()).toEqual([])

    // Background subagent receipt reports status: running and must stay open.
    updateRoot(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_bg',
        title: 'subagent',
        status: 'in_progress'
      },
      11
    )
    updateRoot(
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_bg',
        status: 'completed',
        rawOutput: { metadata: { sessionID: 'ses_bg', status: 'running' } }
      },
      12
    )
    expect(lane.subagents.drainEvidence()).toEqual([])
    expect(lane.subagents.isEnded('ses_bg')).toBe(false)
    expect(lane.subagents.openIds).toEqual(['ses_bg', 'ses_cancel'])

    // Quiet cancel settles only known subagents and ignores non-subagent IDs.
    updateRoot(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_cancel',
        title: 'cancel',
        status: 'in_progress',
        rawInput: { ids: ['ses_cancel', 'sh_other'] }
      },
      13
    )
    const cancelEvents = updateRoot(
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_cancel',
        status: 'completed',
        content: [
          {
            type: 'content',
            content: { type: 'text', text: 'Cancelled ses_cancel.\nCancelled sh_other.' }
          }
        ]
      },
      14
    )
    expect(cancelEvents.filter((event) => event.type === 'text.close')).toEqual([
      expect.objectContaining({
        type: 'text.close',
        item: { id: 'message:["cancel-reply","assistant"]' }
      })
    ])
    expect(lane.subagents.drainEvidence()).toEqual([
      expect.objectContaining({
        type: 'ended',
        outcome: 'cancelled',
        handle: expect.objectContaining({ id: 'ses_cancel' })
      })
    ])
    expect(lane.subagents.has('sh_other')).toBe(false)
    expect(lane.subagents.openIds).toEqual(['ses_bg'])

    // Failed parent tool with sessionId + error settles the subagent with its error.
    updateRoot(
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_bg',
        status: 'failed',
        rawOutput: { metadata: { sessionId: 'ses_bg', status: 'failed' }, error: 'worker crashed' }
      },
      15
    )
    expect(lane.subagents.drainEvidence()).toEqual([
      expect.objectContaining({
        type: 'ended',
        outcome: 'failed',
        lastMessage: 'worker crashed',
        handle: expect.objectContaining({ id: 'ses_bg' })
      })
    ])
    expect(lane.subagents.hasOpen).toBe(false)
  })

  it('acknowledges Stop provisionally without emitting ended and refines on a late provider completion', () => {
    const lane = new AcpTimelineTranslator({ sessionId: 'root', dialect: OPENCODE_ACP_DIALECT })
    lane.openPrompt('prompt-1', 1)
    const report = (params: Record<string, unknown>, at: number): void => {
      lane.notification('opencode/session/child_update', { ...child, ...params }, at)
    }
    report({ type: 'status', status: 'created' }, 2)
    report({ type: 'status', status: 'running' }, 3)
    report(
      {
        type: 'update',
        update: {
          sessionUpdate: 'agent_message_chunk',
          messageId: 'msg-1',
          content: { type: 'text', text: 'Final answer' }
        }
      },
      4
    )
    lane.subagents.drainEvidence()

    const closed = lane.children.acknowledgeStop('child')
    expect(closed).toEqual([expect.objectContaining({ type: 'text.close' })])
    expect(lane.subagents.hasOpen).toBe(false)
    expect(lane.subagents.openIds).toEqual([])
    expect(lane.children.live()).toEqual([])
    expect(lane.children.started('child')).toBe(false)
    expect(lane.subagents.drainEvidence()).toEqual([])

    report({ type: 'status', status: 'completed' }, 5)
    expect(lane.subagents.drainEvidence()).toEqual([
      expect.objectContaining({
        type: 'ended',
        outcome: 'succeeded',
        lastMessage: 'Final answer',
        handle: expect.objectContaining({ id: 'child' })
      })
    ])
    expect(lane.subagents.hasOpen).toBe(false)

    lane.reconcileSubagent('child', 'stopped', 6)
    expect(lane.subagents.drainEvidence()).toEqual([])
  })

  it('recognizes cancelled and aborted child_update statuses in relay frame scanning', () => {
    const line = (status: string) =>
      JSON.stringify({
        jsonrpc: '2.0',
        method: 'opencode/session/child_update',
        params: { ...child, type: 'status', status }
      })
    expect(acpChildSessionEnded(line('completed'))).toBe('child')
    expect(acpChildSessionEnded(line('failed'))).toBe('child')
    expect(acpChildSessionEnded(line('interrupted'))).toBe('child')
    expect(acpChildSessionEnded(line('cancelled'))).toBe('child')
    expect(acpChildSessionEnded(line('aborted'))).toBe('child')
    expect(acpChildSessionEnded(line('running'))).toBeNull()
  })
})
