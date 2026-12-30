import { describe, expect, it } from 'vitest'
import { HERMES_ACP_DIALECT } from '../acp-dialects/hermes-dialect'
import { acpInitializeRequest } from '../protocol/acp-session-runtime-options'
import { withAcpUrlElicitation } from '../requests/acp-url-elicitation'
import { AcpTimelineTranslator } from './acp-timeline-translator'

describe('ACP RFD #1992 subagent_update support', () => {
  it('advertises clientCapabilities.subagents for Hermes while preserving url elicitation', () => {
    const req = acpInitializeRequest({
      clientCapabilities: withAcpUrlElicitation(HERMES_ACP_DIALECT.clientCapabilities)
    })
    expect(req.clientCapabilities).toEqual({
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
      subagents: {},
      elicitation: { url: {} }
    })
  })

  it('maps top-level, nested, tool-progress, terminal, unknown->failed, and reused subagent_update frames', () => {
    const translator = new AcpTimelineTranslator({
      sessionId: 'root-1',
      dialect: HERMES_ACP_DIALECT
    })
    translator.openPrompt('msg-1', 100)

    // Unannounced parent session is ignored (RFD #1992).
    translator.notification(
      'session/update',
      {
        sessionId: 'ghost-parent',
        update: {
          sessionUpdate: 'subagent_update',
          sessionId: 'orphan-child',
          title: 'Should not appear',
          state: { state: 'running' }
        }
      },
      105
    )
    expect(translator.subagents.drainEvidence()).toEqual([])

    // Top-level child announced with running state and Hermes tool metadata.
    translator.notification(
      'session/update',
      {
        sessionId: 'root-1',
        update: {
          sessionUpdate: 'subagent_update',
          sessionId: 'child-1',
          title: 'Audit auth module',
          description: 'Audit auth module thoroughly',
          capabilities: {},
          state: { state: 'running' },
          _meta: { hermes: { task_index: 0, task_count: 2, tool: 'read_file', tool_count: 1 } }
        }
      },
      110
    )
    expect(translator.subagents.drainEvidence()).toEqual([
      {
        type: 'live',
        observedAt: 110,
        child: {
          handle: { idKind: 'task_id', id: 'child-1' },
          kind: 'agent',
          residency: 'background',
          state: 'working',
          description: 'Audit auth module',
          stoppable: true
        }
      },
      {
        type: 'operation',
        observedAt: 110,
        childId: 'child-1',
        operation: { toolName: 'read_file', basis: 'open', observedAt: 110 }
      }
    ])

    // Nested child announced on child-1 carries ownerId: 'child-1'.
    translator.notification(
      'session/update',
      {
        sessionId: 'child-1',
        update: {
          sessionUpdate: 'subagent_update',
          sessionId: 'grandchild-1',
          title: 'Inspect token parser',
          capabilities: {},
          state: { state: 'running' }
        }
      },
      120
    )
    expect(translator.subagents.drainEvidence()).toEqual([
      {
        type: 'live',
        observedAt: 120,
        child: {
          handle: { idKind: 'task_id', id: 'grandchild-1' },
          kind: 'agent',
          residency: 'background',
          state: 'working',
          description: 'Inspect token parser',
          ownerId: 'child-1',
          stoppable: true
        }
      }
    ])

    // Standard RFD #1992 child transcript frame on child-1's own sessionId.
    const childEvents = translator.notification(
      'session/update',
      {
        sessionId: 'child-1',
        update: {
          sessionUpdate: 'agent_message_chunk',
          messageId: 'm-1',
          content: { type: 'text', text: 'Auth audit clean.' }
        }
      },
      130
    )
    expect(childEvents).toEqual([
      {
        type: 'text.delta',
        item: { id: 'message:["child-1:m-1","assistant"]' },
        channel: 'assistant',
        text: 'Auth audit clean.',
        join: { thread: 'root-1', scope: { kind: 'thread' } },
        producer: { agentId: 'child-1', producerKind: 'agent' }
      }
    ])

    // Top-level child finishes with end_turn -> succeeded + final reply attached.
    translator.notification(
      'session/update',
      {
        sessionId: 'root-1',
        update: {
          sessionUpdate: 'subagent_update',
          sessionId: 'child-1',
          state: { state: 'idle', stopReason: 'end_turn' },
          _meta: { hermes: { status: 'completed' } }
        }
      },
      140
    )
    expect(translator.subagents.drainEvidence()).toEqual([
      {
        type: 'ended',
        observedAt: 140,
        handle: { idKind: 'task_id', id: 'child-1' },
        outcome: 'succeeded',
        lastMessage: 'Auth audit clean.'
      }
    ])

    // Hermes timeout (state: unknown) followed by Hermes failure (idle without stopReason + _meta.hermes.status: 'failed').
    translator.notification(
      'session/update',
      {
        sessionId: 'child-1',
        update: {
          sessionUpdate: 'subagent_update',
          sessionId: 'grandchild-1',
          state: { state: 'unknown' },
          _meta: { hermes: { status: 'timeout' } }
        }
      },
      150
    )
    expect(translator.subagents.drainEvidence()).toEqual([
      {
        type: 'ended',
        observedAt: 150,
        handle: { idKind: 'task_id', id: 'grandchild-1' },
        outcome: 'unknown'
      }
    ])

    translator.notification(
      'session/update',
      {
        sessionId: 'child-1',
        update: {
          sessionUpdate: 'subagent_update',
          sessionId: 'grandchild-1',
          state: { state: 'idle', message: 'Upstream 503' },
          _meta: { hermes: { status: 'failed' } }
        }
      },
      160
    )
    expect(translator.subagents.drainEvidence()).toEqual([
      {
        type: 'ended',
        observedAt: 160,
        handle: { idKind: 'task_id', id: 'grandchild-1' },
        outcome: 'failed',
        lastMessage: 'Upstream 503'
      }
    ])

    // Reused child restarts with a new runId, and a label-only patch updates description.
    translator.notification(
      'session/update',
      {
        sessionId: 'root-1',
        update: {
          sessionUpdate: 'subagent_update',
          sessionId: 'child-1',
          state: { state: 'running' }
        }
      },
      170
    )
    const restarted = translator.subagents.drainEvidence()
    expect(restarted).toHaveLength(1)
    expect(restarted[0]).toMatchObject({
      type: 'live',
      observedAt: 170,
      restart: true,
      child: {
        handle: { idKind: 'task_id', id: 'child-1' },
        state: 'working'
      }
    })

    translator.notification(
      'session/update',
      {
        sessionId: 'root-1',
        update: {
          sessionUpdate: 'subagent_update',
          sessionId: 'child-1',
          title: 'Audit auth module (pass 2)'
        }
      },
      175
    )
    expect(translator.subagents.drainEvidence()).toEqual([
      {
        type: 'live',
        observedAt: 175,
        child: {
          handle: {
            idKind: 'task_id',
            id: 'child-1',
            runId: restarted[0]?.type === 'live' ? restarted[0].child.handle.runId : undefined
          },
          kind: 'agent',
          residency: 'background',
          state: 'working',
          description: 'Audit auth module (pass 2)',
          stoppable: true
        }
      }
    ])

    // Cancelled + error stopReasons and replay suppression.
    translator.notification(
      'session/update',
      {
        sessionId: 'root-1',
        update: {
          sessionUpdate: 'subagent_update',
          sessionId: 'child-1',
          state: { state: 'idle', stopReason: 'cancelled' }
        }
      },
      180
    )
    expect(translator.subagents.drainEvidence()[0]).toMatchObject({
      type: 'ended',
      outcome: 'cancelled'
    })

    translator.notification(
      'session/update',
      {
        sessionId: 'root-1',
        update: {
          sessionUpdate: 'subagent_update',
          sessionId: 'child-replayed',
          title: 'Replayed',
          state: { state: 'running' }
        },
        _meta: { isReplay: true }
      },
      190
    )
    expect(translator.subagents.drainEvidence()).toEqual([])

    // Observer tool input preview is preserved when a name-only native subagent_update arrives mid-call.
    translator.notification(
      'hermes/session/child_update',
      {
        type: 'status',
        rootSessionId: 'root-1',
        childSessionId: 'handoff-child',
        label: 'Check handoff',
        state: 'working',
        started: true
      },
      200
    )
    translator.notification(
      'hermes/session/child_update',
      {
        type: 'update',
        rootSessionId: 'root-1',
        childSessionId: 'handoff-child',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'handoff-child:call-1',
          title: 'read_file',
          status: 'in_progress',
          rawInput: { path: 'src/app.ts' }
        }
      },
      205
    )
    expect(translator.subagents.drainEvidence().at(-1)).toMatchObject({
      type: 'operation',
      childId: 'handoff-child',
      operation: { toolName: 'read_file', input: 'src/app.ts' }
    })
    translator.notification(
      'session/update',
      {
        sessionId: 'root-1',
        update: {
          sessionUpdate: 'subagent_update',
          sessionId: 'handoff-child',
          state: { state: 'running' },
          _meta: { hermes: { tool: 'read_file', tool_count: 1 } }
        }
      },
      210
    )
    expect(translator.subagents.drainEvidence().filter((e) => e.type === 'operation')).toEqual([])

    // A subsequent same-name invocation with a higher tool_count still publishes progress.
    translator.notification(
      'session/update',
      {
        sessionId: 'root-1',
        update: {
          sessionUpdate: 'subagent_update',
          sessionId: 'handoff-child',
          state: { state: 'running' },
          _meta: { hermes: { tool: 'read_file', tool_count: 2 } }
        }
      },
      215
    )
    expect(translator.subagents.drainEvidence().filter((e) => e.type === 'operation')).toEqual([
      {
        type: 'operation',
        observedAt: 215,
        childId: 'handoff-child',
        operation: { toolName: 'read_file', basis: 'open', observedAt: 215 }
      }
    ])
  })
})
