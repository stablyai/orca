import { describe, expect, it } from 'vitest'
import { GENERIC_ACP_DIALECT } from './acp-dialect'
import { ORCA_CHILD_SESSION_CAPABILITY, ORCA_CHILD_UPDATE_METHOD } from './generic-subagents'
import { AcpStructuredOptions } from '../options/acp-structured-options'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'
import { sessionSlashCommandSuggestions } from '#shared/native-chat/input/commands/native-chat-slash-commands'
import { nativeChatSessionSkills } from '#shared/native-chat/input/commands/native-chat-skill-visibility'
import { deriveComposerAutocomplete } from '#shared/native-chat/input/composer/native-chat-composer-autocomplete'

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

  it('joins adjacent streamed text blocks in subagent content reply without splitting words', () => {
    const translator = new AcpTimelineTranslator({
      sessionId: 'root-stream-reply',
      dialect: GENERIC_ACP_DIALECT
    })
    translator.openPrompt('turn-1', 360)

    translator.notification(
      'session/update',
      {
        sessionId: 'root-stream-reply',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'call-stream-1',
          title: 'Agent',
          status: 'in_progress',
          rawInput: { prompt: 'Summarize' }
        }
      },
      370
    )
    translator.subagents.drainEvidence()

    translator.notification(
      'session/update',
      {
        sessionId: 'root-stream-reply',
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'call-stream-1',
          status: 'completed',
          content: [
            { type: 'content', content: { type: 'text', text: 'Research on Beam' } },
            { type: 'content', content: { type: 'text', text: '' } },
            { type: 'content', content: { type: 'text', text: '-F' } },
            { type: 'content', content: { type: 'text', text: 'iber Coupling' } },
            { type: 'terminal', terminalId: 'term-1' },
            { type: 'content', content: { type: 'text', text: 'Next section' } }
          ]
        }
      },
      380
    )
    expect(translator.subagents.drainEvidence()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'ended',
          outcome: 'succeeded',
          lastMessage: 'Research on Beam-Fiber Coupling\nNext section'
        })
      ])
    )
  })

  it('keeps a tool-call subagent non-stoppable on stateless reports until it becomes a live child session', () => {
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
    expect(translator.children.live()).toEqual([])
    expect(translator.subagents.openNonStoppableIds).toEqual(['tool-sub-1'])

    // A report without state does not register a live child session, so the row stays non-stoppable.
    translator.notification(
      'session/update',
      {
        sessionId: 'root-non-stoppable',
        update: {
          sessionUpdate: 'subagent_update',
          sessionId: 'tool-sub-1',
          title: 'Refined audit'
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
    expect(translator.children.live()).toEqual([])
    expect(translator.subagents.openNonStoppableIds).toEqual(['tool-sub-1'])

    // Once the agent reports the child as running, it joins live child sessions and becomes stoppable.
    translator.notification(
      'session/update',
      {
        sessionId: 'root-non-stoppable',
        update: {
          sessionUpdate: 'subagent_update',
          sessionId: 'tool-sub-1',
          title: 'Active audit',
          state: { state: 'running' }
        }
      },
      430
    )
    expect(translator.subagents.drainEvidence()).toEqual([
      expect.objectContaining({
        type: 'live',
        child: expect.objectContaining({
          handle: { idKind: 'task_id', id: 'tool-sub-1' },
          state: 'working',
          description: 'Active audit',
          stoppable: true
        })
      })
    ])
    expect(translator.children.live()).toEqual(['tool-sub-1'])
    expect(translator.subagents.openNonStoppableIds).toEqual([])

    // Subsequent stateless reports keep Stop available while the id is in live child sessions.
    translator.notification(
      'session/update',
      {
        sessionId: 'root-non-stoppable',
        update: {
          sessionUpdate: 'subagent_update',
          sessionId: 'tool-sub-1',
          title: 'Still active'
        }
      },
      440
    )
    expect(translator.subagents.drainEvidence()).toEqual([
      expect.objectContaining({
        type: 'live',
        child: expect.objectContaining({
          handle: { idKind: 'task_id', id: 'tool-sub-1' },
          state: 'working',
          description: 'Still active',
          stoppable: true
        })
      })
    ])
    expect(translator.children.live()).toEqual(['tool-sub-1'])
    expect(translator.subagents.openNonStoppableIds).toEqual([])
  })
})

describe('GENERIC_ACP_DIALECT skill commands', () => {
  it('classifies skill-prefixed, type=skill, and SKILL.md metadata commands as skills while keeping ordinary commands dispatchable', () => {
    const options = new AcpStructuredOptions(GENERIC_ACP_DIALECT)
    options.adoptCommands([
      {
        name: 'skill:project-memory',
        description: 'Remember project conventions',
        input: { hint: '[arguments]' },
        _meta: { scope: 'user', path: 'C:\\Users\\dev\\.agents\\skills\\project-memory\\SKILL.md' }
      },
      {
        name: 'review',
        description: 'Review staged diff',
        _meta: { type: 'skill' }
      },
      {
        name: 'audit',
        description: 'Run project audit',
        _meta: { scope: 'project', path: '/repo/.agents/skills/audit/SKILL.md' }
      },
      {
        name: 'deploy',
        description: 'Run deploy command',
        _meta: { scope: 'project', path: '/repo/.agents/commands/deploy.md' }
      },
      {
        name: 'skill:',
        description: 'Empty skill name'
      },
      {
        name: 'compact',
        description: 'Compact context'
      }
    ])

    const reported = options.readCommands() ?? []
    expect(reported.map(({ name, kind, argumentHint }) => ({ name, kind, argumentHint }))).toEqual([
      { name: 'skill:project-memory', kind: 'skill', argumentHint: '[arguments]' },
      { name: 'review', kind: 'skill', argumentHint: undefined },
      { name: 'audit', kind: 'skill', argumentHint: undefined },
      { name: 'deploy', kind: 'command', argumentHint: undefined },
      { name: 'skill:', kind: 'command', argumentHint: undefined },
      { name: 'compact', kind: 'command', argumentHint: undefined }
    ])

    const commands = sessionSlashCommandSuggestions('wait-acp', reported)
    const skills = nativeChatSessionSkills('wait-acp', reported)
    const menu = deriveComposerAutocomplete(
      '/skill',
      6,
      commands,
      [],
      null,
      undefined,
      null,
      skills
    )
    expect(menu.mode).toBe('slash')
    if (menu.mode === 'slash') {
      expect(menu.skillsEnabled).toBe(true)
      expect(menu.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: 'skill',
            name: 'skill:project-memory',
            token: '/skill:project-memory',
            argumentHint: '[arguments]'
          })
        ])
      )
      expect(
        menu.items.some((item) => item.kind === 'command' && item.name === 'skill:project-memory')
      ).toBe(false)
    }
  })
})
