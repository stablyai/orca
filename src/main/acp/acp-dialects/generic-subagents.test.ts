import { describe, expect, it } from 'vitest'
import { GENERIC_ACP_DIALECT } from './acp-dialect'
import { ORCA_CHILD_SESSION_CAPABILITY, ORCA_CHILD_UPDATE_METHOD } from './generic-subagents'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'

describe('GENERIC_ACP_DIALECT subagents view support', () => {
  it('advertises the Orca child-session capability and streams nested orca/session/child_update frames', () => {
    expect(GENERIC_ACP_DIALECT.clientCapabilities?._meta).toEqual({
      [ORCA_CHILD_SESSION_CAPABILITY]: true
    })

    const translator = new AcpTimelineTranslator({
      sessionId: 'root-1',
      dialect: GENERIC_ACP_DIALECT
    })

    // Start root turn
    translator.openPrompt('turn-1', 100)

    // Announce running child subagent
    translator.notification(
      ORCA_CHILD_UPDATE_METHOD,
      {
        rootSessionId: 'root-1',
        childSessionId: 'child-1',
        parentSessionId: 'root-1',
        label: 'Inspect tests',
        type: 'status',
        state: 'working',
        started: true,
        tokens: 420
      },
      110
    )
    const liveEvidence = translator.subagents.drainEvidence()
    expect(liveEvidence).toHaveLength(1)
    expect(liveEvidence[0]).toMatchObject({
      type: 'live',
      child: {
        description: 'Inspect tests',
        state: 'working',
        totalTokens: 420
      }
    })
    expect(translator.subagents.has('child-1')).toBe(true)
    expect(translator.subagents.hasOpen).toBe(true)

    // Stream an assistant message chunk from the child
    const streamed = translator.notification(
      ORCA_CHILD_UPDATE_METHOD,
      {
        rootSessionId: 'root-1',
        childSessionId: 'child-1',
        parentSessionId: 'root-1',
        type: 'update',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'All 12 tests passed.' }
        }
      },
      120
    )
    expect(
      streamed.some(
        (event) =>
          event.type === 'text.delta' &&
          event.text === 'All 12 tests passed.' &&
          event.producer?.agentId === 'child-1'
      )
    ).toBe(true)

    // Replay notifications are ignored
    const replayed = translator.notification(
      ORCA_CHILD_UPDATE_METHOD,
      {
        rootSessionId: 'root-1',
        childSessionId: 'child-replay',
        parentSessionId: 'root-1',
        type: 'status',
        state: 'working',
        _meta: { isReplay: true }
      },
      125
    )
    expect(replayed).toEqual([])
    expect(translator.subagents.has('child-replay')).toBe(false)

    // Complete child subagent
    translator.notification(
      ORCA_CHILD_UPDATE_METHOD,
      {
        rootSessionId: 'root-1',
        childSessionId: 'child-1',
        parentSessionId: 'root-1',
        type: 'status',
        state: 'completed'
      },
      130
    )
    const settledEvidence = translator.subagents.drainEvidence()
    expect(
      settledEvidence.some((edge) => edge.type === 'ended' && edge.outcome === 'succeeded')
    ).toBe(true)
    expect(translator.subagents.hasOpen).toBe(false)
  })

  it('tracks standard ACP RFD #1992 subagent_update notifications and child session frames', () => {
    const translator = new AcpTimelineTranslator({
      sessionId: 'root-rfd',
      dialect: GENERIC_ACP_DIALECT
    })
    translator.openPrompt('turn-1', 200)

    translator.notification(
      'session/update',
      {
        sessionId: 'root-rfd',
        update: {
          sessionUpdate: 'subagent_update',
          sessionId: 'sub-rfd-1',
          title: 'Security audit',
          state: { state: 'running' }
        }
      },
      210
    )
    const rfdLive = translator.subagents.drainEvidence()
    expect(rfdLive).toHaveLength(1)
    expect(rfdLive[0]).toMatchObject({
      type: 'live',
      child: { description: 'Security audit', state: 'working' }
    })
    expect(translator.subagents.hasOpen).toBe(true)

    const childMsg = translator.notification(
      'session/update',
      {
        sessionId: 'sub-rfd-1',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'No vulnerabilities found.' }
        }
      },
      220
    )
    expect(
      childMsg.some(
        (event) =>
          event.type === 'text.delta' &&
          event.text === 'No vulnerabilities found.' &&
          event.producer?.agentId === 'sub-rfd-1'
      )
    ).toBe(true)

    translator.notification(
      'session/update',
      {
        sessionId: 'root-rfd',
        update: {
          sessionUpdate: 'subagent_update',
          sessionId: 'sub-rfd-1',
          state: { state: 'idle', stopReason: 'end_turn' }
        }
      },
      230
    )
    expect(translator.subagents.hasOpen).toBe(false)
  })

  it('maps Task/Agent subagent tool calls without false-positiving ordinary tools or pre-start refusals', () => {
    const translator = new AcpTimelineTranslator({
      sessionId: 'root-tools',
      dialect: GENERIC_ACP_DIALECT
    })
    translator.openPrompt('turn-1', 300)

    // Ordinary non-subagent tool call must not open a subagent
    translator.notification(
      'session/update',
      {
        sessionId: 'root-tools',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'call-read',
          title: 'Read',
          status: 'in_progress',
          rawInput: { path: 'README.md' }
        }
      },
      305
    )
    expect(translator.subagents.anyStarted).toBe(false)

    // Pending Task followed by a status-less input update (claude-agent-acp pattern) stays pending until approved,
    // and refusal must not emit a failed subagent run.
    translator.notification(
      'session/update',
      {
        sessionId: 'root-tools',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'call-refused',
          title: 'Task',
          status: 'pending',
          rawInput: {}
        }
      },
      310
    )
    translator.notification(
      'session/update',
      {
        sessionId: 'root-tools',
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'call-refused',
          rawInput: { description: 'Run migrations', subagent_type: 'worker' }
        }
      },
      312
    )
    expect(translator.subagents.has('call-refused')).toBe(false)
    expect(translator.subagents.drainEvidence()).toHaveLength(0)
    translator.notification(
      'session/update',
      {
        sessionId: 'root-tools',
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'call-refused',
          status: 'failed',
          rawOutput: { text: 'Permission denied' }
        }
      },
      315
    )
    expect(translator.subagents.has('call-refused')).toBe(false)
    expect(translator.subagents.drainEvidence()).toHaveLength(0)

    // Started Agent tool call opens a non-stoppable subagent and settles with its reply
    translator.notification(
      'session/update',
      {
        sessionId: 'root-tools',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'call-agent-1',
          title: 'Agent',
          status: 'in_progress',
          rawInput: { description: 'Trace memory leak', subagent_type: 'explorer' }
        }
      },
      320
    )
    const toolLive = translator.subagents.drainEvidence()
    expect(toolLive).toHaveLength(1)
    expect(toolLive[0]).toMatchObject({
      type: 'live',
      child: { description: 'Trace memory leak', state: 'working', stoppable: false }
    })
    expect(translator.subagents.has('call-agent-1')).toBe(true)
    expect(translator.subagents.hasOpen).toBe(true)

    translator.notification(
      'session/update',
      {
        sessionId: 'root-tools',
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'call-agent-1',
          status: 'completed',
          rawOutput: { text: 'Leak is in cache map' }
        }
      },
      330
    )
    const toolSettled = translator.subagents.drainEvidence()
    expect(
      toolSettled.some(
        (edge) =>
          edge.type === 'ended' &&
          edge.outcome === 'succeeded' &&
          edge.lastMessage === 'Leak is in cache map'
      )
    ).toBe(true)
    expect(translator.subagents.hasOpen).toBe(false)

    // Preserves _meta.subagent.id when completion omits _meta, and extracts text from standard ACP content blocks.
    translator.notification(
      'session/update',
      {
        sessionId: 'root-tools',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'call-meta-1',
          title: 'Task',
          status: 'in_progress',
          _meta: { subagent: { id: 'agent-explicit-1', label: 'Audit' } }
        }
      },
      340
    )
    expect(translator.subagents.openIds).toEqual(['agent-explicit-1'])
    expect(translator.subagents.openNonStoppableIds).toEqual(['agent-explicit-1'])
    translator.subagents.drainEvidence()

    translator.notification(
      'session/update',
      {
        sessionId: 'root-tools',
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'call-meta-1',
          status: 'completed',
          content: [{ type: 'content', content: { type: 'text', text: 'Content-only reply' } }]
        }
      },
      350
    )
    expect(translator.subagents.openIds).toEqual([])
    expect(translator.subagents.drainEvidence()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'ended',
          outcome: 'succeeded',
          lastMessage: 'Content-only reply'
        })
      ])
    )
  })

  it('keeps non-stoppable tool-call subagents non-stoppable across follow-up live updates and reconcile', () => {
    const translator = new AcpTimelineTranslator({
      sessionId: 'root-non-stoppable',
      dialect: GENERIC_ACP_DIALECT
    })
    translator.openPrompt('turn-1', 400)

    translator.notification(
      'session/update',
      {
        sessionId: 'root-non-stoppable',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'call-meta-2',
          title: 'Task',
          status: 'in_progress',
          _meta: { subagent: { id: 'tool-sub-1', label: 'Initial audit' } }
        }
      },
      410
    )
    expect(translator.subagents.drainEvidence()).toEqual([
      expect.objectContaining({
        type: 'live',
        child: expect.objectContaining({
          handle: { idKind: 'task_id', id: 'tool-sub-1' },
          state: 'working',
          description: 'Initial audit',
          stoppable: false
        })
      })
    ])

    // Follow-up live update omitting `stoppable` (e.g. subagent_update metadata patch) must stay non-stoppable.
    translator.notification(
      'session/update',
      {
        sessionId: 'root-non-stoppable',
        update: {
          sessionUpdate: 'subagent_update',
          sessionId: 'tool-sub-1',
          title: 'Refined audit',
          state: { state: 'running' }
        }
      },
      420
    )
    expect(translator.subagents.drainEvidence()).toEqual([
      expect.objectContaining({
        type: 'live',
        child: expect.objectContaining({
          handle: { idKind: 'task_id', id: 'tool-sub-1' },
          state: 'working',
          description: 'Refined audit',
          stoppable: false
        })
      })
    ])
    expect(translator.subagents.openNonStoppableIds).toEqual(['tool-sub-1'])

    // Reconciling a non-stoppable subagent (e.g. restored across detach/reattach) also preserves `stoppable: false`.
    translator.subagents.reconcile('tool-sub-1', 'idle', 'root-non-stoppable', 430)
    expect(translator.subagents.drainEvidence()).toEqual([
      expect.objectContaining({
        type: 'live',
        child: expect.objectContaining({
          handle: { idKind: 'task_id', id: 'tool-sub-1' },
          state: 'idle',
          stoppable: false
        })
      })
    ])

    // A label-only patch while idle preserves both `liveState: 'idle'` and `stoppable: false`.
    translator.subagents.translate(
      [{ id: 'tool-sub-1', label: 'Waiting on review' }],
      { thread: 'root-non-stoppable' },
      440
    )
    expect(translator.subagents.drainEvidence()).toEqual([
      expect.objectContaining({
        type: 'live',
        child: expect.objectContaining({
          handle: { idKind: 'task_id', id: 'tool-sub-1' },
          state: 'idle',
          description: 'Waiting on review',
          stoppable: false
        })
      })
    ])

    // Ending and restarting as a new child-session run resets sticky non-stoppable state.
    translator.subagents.reconcile('tool-sub-1', 'completed', 'root-non-stoppable', 450)
    translator.subagents.drainEvidence()
    translator.subagents.translate(
      [{ id: 'tool-sub-1', state: 'working', restart: true }],
      { thread: 'root-non-stoppable' },
      460
    )
    expect(translator.subagents.drainEvidence()).toEqual([
      expect.objectContaining({
        type: 'live',
        restart: true,
        child: expect.objectContaining({
          handle: expect.objectContaining({ idKind: 'task_id', id: 'tool-sub-1' }),
          state: 'working',
          stoppable: true
        })
      })
    ])
    expect(translator.subagents.openNonStoppableIds).toEqual([])
  })
})
