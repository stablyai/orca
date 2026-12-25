import { mkdirSync, mkdtempSync, rmSync, writeFileSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp/acp-dialects/antigravity-dialect'
import { AcpStructuredLane } from '../acp/journal/acp-structured-lane'
import { AcpSessionLaneSlot } from '../acp/session/acp-session-lane-slot'
import { AcpTimelineTranslator } from '../acp/timeline/acp-timeline-translator'
import { emptyFileTail, readAppendedLines } from './antigravity-brain-paths'
import { buildChildStepUpdates } from './antigravity-child-transcript-codec'
import { ANTIGRAVITY_CHILD_UPDATE_METHOD } from '../acp/acp-dialects/antigravity-child-sessions'
import {
  createAntigravityChildSessionObserver,
  isSafeAntigravityConversationId,
  resolveAntigravityBrainDir
} from './antigravity-child-session-observer'

const tempDirs: string[] = []

function makeTempBrain(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-agy-children-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('resolveAntigravityBrainDir', () => {
  it('prefers --gemini-dir and --app-data-dir flags for Orca-owned homes', () => {
    const dir = resolveAntigravityBrainDir(
      {
        args: [
          'acp',
          '--gemini-dir',
          '/state/antigravity-agy-chat',
          '--app-data-dir',
          'antigravity-acp'
        ],
        env: { HOME: '/users/alice', GEMINI_HOME: '/users/alice/.gemini' }
      },
      '/users/alice'
    )
    expect(dir).toBe(join('/state/antigravity-agy-chat', 'antigravity-acp', 'brain'))
  })

  it('supports equals-delimited Go flags and falls back to HOME or USERPROFILE', () => {
    expect(
      resolveAntigravityBrainDir(
        {
          args: ['acp', '--gemini_dir=/custom/gemini', '--app_data_dir=custom-app'],
          env: {}
        },
        '/users/bob'
      )
    ).toBe(join('/custom/gemini', 'custom-app', 'brain'))

    expect(
      resolveAntigravityBrainDir(
        {
          args: ['acp'],
          env: { USERPROFILE: '/users/carol' }
        },
        '/users/fallback'
      )
    ).toBe(join('/users/carol', '.gemini', 'antigravity-cli', 'brain'))
  })
})

describe('isSafeAntigravityConversationId', () => {
  it('rejects path traversal and empty identifiers', () => {
    expect(isSafeAntigravityConversationId('f4a656b3-6007-4ca0-8b42-e3223c31ac7b')).toBe(true)
    expect(isSafeAntigravityConversationId('../escape')).toBe(false)
    expect(isSafeAntigravityConversationId('a/b')).toBe(false)
    expect(isSafeAntigravityConversationId('a\\b')).toBe(false)
    expect(isSafeAntigravityConversationId('')).toBe(false)
  })
})

describe('createAntigravityChildSessionObserver', () => {
  it('surfaces Swarm workers, transitions working -> idle -> stopped, and streams child steps through AcpTimelineTranslator', async () => {
    const brainDir = makeTempBrain()
    const rootId = 'f9c5f996-20ab-420b-a8a6-33381fd4d166'
    const workerId = 'f4a656b3-6007-4ca0-8b42-e3223c31ac7b'
    const swarmDir = join(brainDir, rootId, '.system_generated', 'swarm')
    const workerLogDir = join(brainDir, workerId, '.system_generated', 'logs')
    mkdirSync(swarmDir, { recursive: true })
    mkdirSync(workerLogDir, { recursive: true })

    writeFileSync(
      join(swarmDir, 'members.json'),
      JSON.stringify({
        title: 'Pinger test swarm',
        members: {
          coordinator: {
            conversation_id: rootId,
            role: 'coordinator',
            phase: 'RUNNING',
            wake_mode: 'mentions',
            killed: false,
            model: 'gemini-4-neon-high'
          },
          pinger: {
            conversation_id: workerId,
            role: 'worker',
            phase: 'RUNNING',
            wake_mode: 'working',
            killed: false,
            applied_model: 'gemini-4-neon-low'
          },
          traversal: {
            conversation_id: '../evil-escape',
            role: 'worker',
            phase: 'RUNNING',
            wake_mode: 'working',
            killed: false
          }
        }
      })
    )

    writeFileSync(
      join(workerLogDir, 'transcript.jsonl'),
      `${JSON.stringify({
        step_index: 2,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        model: 'gemini-4-neon-low',
        input_tokens: 15000,
        cache_read_tokens: 0,
        output_tokens: 100,
        thinking: 'Checking tests before posting.',
        content: 'Posted PONG to the board.',
        tool_calls: [
          { name: 'run_command', args: { CommandLine: '"pnpm test parser"', Cwd: '"/repo"' } },
          { name: 'post_message', args: { text: '"@coordinator [done] PONG"' } }
        ]
      })}\n`
    )

    const translator = new AcpTimelineTranslator({
      sessionId: rootId,
      dialect: ANTIGRAVITY_ACP_DIALECT,
      agentName: 'Antigravity'
    })
    translator.openPrompt('turn-1', 1_000)

    const allEvents: ReturnType<AcpTimelineTranslator['notification']> = []
    const allEvidence: ReturnType<AcpTimelineTranslator['subagents']['drainEvidence']> = []

    const observer = createAntigravityChildSessionObserver(
      {
        launch: { args: ['acp'], env: {} },
        providerSessionId: rootId,
        emit: (method, params) => {
          allEvents.push(...translator.notification(method, params, 2_000))
          allEvidence.push(...translator.subagents.drainEvidence())
        },
        now: () => 2_000
      },
      { brainDir }
    )
    expect(observer).not.toBeNull()
    await observer!.flushForTest!()

    // Malicious traversal member is rejected; only real worker is surfaced.
    expect(translator.subagents.has(workerId)).toBe(true)
    expect(translator.subagents.has('../evil-escape')).toBe(false)

    // Evidence records the live working worker with label and token total.
    expect(
      allEvidence.some(
        (ev) =>
          ev.type === 'live' &&
          ev.child.handle.id === workerId &&
          ev.child.state === 'working' &&
          ev.child.description === 'pinger (gemini-4-neon-low)'
      )
    ).toBe(true)
    expect(
      allEvidence.some(
        (ev) =>
          ev.type === 'live' && ev.child.handle.id === workerId && ev.child.totalTokens === 15100
      )
    ).toBe(true)

    // Child transcript steps were translated into thread-scoped producer frames.
    expect(
      allEvents.some(
        (ev) =>
          ev.type === 'text.delta' &&
          ev.channel === 'reasoning' &&
          ev.producer?.agentId === workerId &&
          ev.text.includes('Checking tests')
      )
    ).toBe(true)
    expect(
      allEvents.some(
        (ev) =>
          ev.type === 'item.close' &&
          ev.body.kind === 'tool-call' &&
          ev.body.name === 'execute' &&
          ev.producer?.agentId === workerId
      )
    ).toBe(true)
    expect(
      allEvents.some(
        (ev) =>
          ev.type === 'text.delta' &&
          ev.channel === 'assistant' &&
          ev.producer?.agentId === workerId &&
          ev.text.includes('Posted PONG')
      )
    ).toBe(true)

    // Re-flushing without file changes emits no duplicate tool/text events.
    const countBefore = allEvents.length
    await observer!.flushForTest!()
    expect(allEvents.length).toBe(countBefore)

    // Worker parks on the board (wake_mode: mentions) -> idle, then is killed -> stopped.
    writeFileSync(
      join(swarmDir, 'members.json'),
      JSON.stringify({
        title: 'Pinger test swarm',
        members: {
          pinger: {
            conversation_id: workerId,
            role: 'worker',
            phase: 'RUNNING',
            wake_mode: 'mentions',
            killed: false,
            applied_model: 'gemini-4-neon-low'
          }
        }
      })
    )
    await observer!.flushForTest!()
    expect(
      allEvidence.some(
        (ev) => ev.type === 'live' && ev.child.handle.id === workerId && ev.child.state === 'idle'
      )
    ).toBe(true)

    writeFileSync(
      join(swarmDir, 'members.json'),
      JSON.stringify({
        title: 'Pinger test swarm',
        members: {
          pinger: {
            conversation_id: workerId,
            role: 'worker',
            phase: 'KILLED',
            desired_state: 'KILLED',
            wake_mode: 'working',
            killed: true,
            applied_model: 'gemini-4-neon-low'
          }
        }
      })
    )
    await observer!.flushForTest!()
    expect(
      allEvidence.some(
        (ev) => ev.type === 'ended' && ev.handle.id === workerId && ev.outcome === 'cancelled'
      )
    ).toBe(true)

    observer!.dispose()
  })

  it('tracks invoke_subagent spawns without replaying pre-resume history and settles on idle wakeup', async () => {
    const brainDir = makeTempBrain()
    const rootId = '4e437280-4f1a-4ebb-8e8a-01d7691fab2c'
    const oldChildId = '11111111-1111-4111-8111-111111111111'
    const childId = 'dcc3239a-1a74-461f-b43d-aacb3468c531'
    const parentLogDir = join(brainDir, rootId, '.system_generated', 'logs')
    const childLogDir = join(brainDir, childId, '.system_generated', 'logs')
    mkdirSync(parentLogDir, { recursive: true })
    mkdirSync(childLogDir, { recursive: true })

    // Pre-existing historical spawn written before this session attached must not be replayed.
    const parentTranscript = join(parentLogDir, 'transcript.jsonl')
    writeFileSync(
      parentTranscript,
      `${JSON.stringify({
        step_index: 0,
        type: 'GENERIC',
        content: `Created the following subagent:\n{\n  "conversationId": "${oldChildId}"\n}`
      })}\n`
    )

    const translator = new AcpTimelineTranslator({
      sessionId: rootId,
      dialect: ANTIGRAVITY_ACP_DIALECT,
      agentName: 'Antigravity'
    })
    translator.openPrompt('turn-1', 1_000)

    const evidence: ReturnType<AcpTimelineTranslator['subagents']['drainEvidence']> = []
    const observer = createAntigravityChildSessionObserver(
      {
        launch: { args: ['acp'], env: {} },
        providerSessionId: rootId,
        emit: (method, params) => {
          translator.notification(method, params, 2_000)
          evidence.push(...translator.subagents.drainEvidence())
        },
        now: () => 2_000
      },
      { brainDir }
    )

    await observer!.flushForTest!()
    expect(translator.subagents.has(oldChildId)).toBe(false)

    appendFileSync(
      parentTranscript,
      `${[
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          tool_calls: [
            {
              name: 'invoke_subagent',
              args: { Role: '"Ping Tester"', TypeName: '"research"', Model: '"flash_lite"' }
            }
          ]
        }),
        JSON.stringify({
          step_index: 2,
          type: 'GENERIC',
          content: `Created the following subagent:\n{\n  "conversationId":  "${childId}"\n}`
        })
      ].join('\n')}\n`
    )

    writeFileSync(
      join(childLogDir, 'transcript.jsonl'),
      `${JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        model: 'gemini-3.5-flash-lite',
        input_tokens: 8000,
        output_tokens: 2,
        content: 'PONG'
      })}\n`
    )

    await observer!.flushForTest!()
    expect(translator.subagents.has(oldChildId)).toBe(false)
    expect(
      evidence.some(
        (ev) =>
          ev.type === 'live' &&
          ev.child.handle.id === childId &&
          ev.child.state === 'working' &&
          ev.child.description === 'Ping Tester'
      )
    ).toBe(true)

    appendFileSync(
      parentTranscript,
      `${JSON.stringify({
        step_index: 4,
        type: 'SYSTEM_MESSAGE',
        content: `<SYSTEM_MESSAGE>\n[Message] sender=system content=Subagent ${childId} has gone idle. This was the subagent's most recent response: PONG\n</SYSTEM_MESSAGE>`
      })}\n`
    )

    await observer!.flushForTest!()
    expect(
      evidence.some(
        (ev) =>
          ev.type === 'ended' &&
          ev.handle.id === childId &&
          ev.outcome === 'succeeded' &&
          ev.lastMessage === 'PONG'
      )
    ).toBe(true)

    observer!.dispose()
  })

  it('settles send_message subagents, uses subagent metadata labels, reclaims capacity, and avoids replay on wakeup', async () => {
    const brainDir = makeTempBrain()
    const rootId = '5e403dc2-d32a-4043-9f08-0c422b1aaf4c'
    const child1 = '11111111-1111-4111-8111-111111111111'
    const child2 = '22222222-2222-4222-8222-222222222222'
    const parentLogDir = join(brainDir, rootId, '.system_generated', 'logs')
    const subMetaDir = join(brainDir, rootId, '.system_generated', 'subagents')
    mkdirSync(parentLogDir, { recursive: true })
    mkdirSync(subMetaDir, { recursive: true })
    mkdirSync(join(brainDir, child1, '.system_generated', 'logs'), { recursive: true })
    mkdirSync(join(brainDir, child2, '.system_generated', 'logs'), { recursive: true })

    writeFileSync(
      join(subMetaDir, `${child1}.json`),
      JSON.stringify({
        conversationId: child1,
        subagentDescriptor: { typeName: 'self', role: 'Exact Metadata Role' },
        state: 'SUBAGENT_STATE_ALIVE'
      })
    )

    const parentTranscript = join(parentLogDir, 'transcript.jsonl')
    writeFileSync(parentTranscript, '')

    const translator = new AcpTimelineTranslator({
      sessionId: rootId,
      dialect: ANTIGRAVITY_ACP_DIALECT,
      agentName: 'Antigravity'
    })
    translator.openPrompt('turn-1', 1_000)

    const emitted: { method: string; params: unknown }[] = []
    const evidence: ReturnType<AcpTimelineTranslator['subagents']['drainEvidence']> = []
    const observer = createAntigravityChildSessionObserver(
      {
        launch: { args: ['acp'], env: {} },
        providerSessionId: rootId,
        emit: (method, params) => {
          emitted.push({ method, params })
          translator.notification(method, params, 2_000)
          evidence.push(...translator.subagents.drainEvidence())
        },
        now: () => 2_000
      },
      { brainDir, maxTrackedChildren: 1 }
    )

    await observer!.flushForTest!()

    // Child 1 spawns, sends a message to parent, and ends its turn without "has gone idle".
    appendFileSync(
      parentTranscript,
      `${JSON.stringify({
        step_index: 1,
        type: 'GENERIC',
        content: `Created the following subagent:\n{\n  "conversationId": "${child1}"\n}`
      })}\n`
    )
    const child1Log = join(brainDir, child1, '.system_generated', 'logs', 'transcript.jsonl')
    writeFileSync(
      child1Log,
      `${[
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          tool_calls: [{ name: 'send_message', args: { Recipient: `"${rootId}"` } }]
        }),
        JSON.stringify({
          step_index: 2,
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          content: 'Reported via send_message.'
        })
      ].join('\n')}\n`
    )
    appendFileSync(
      parentTranscript,
      `${JSON.stringify({
        step_index: 2,
        type: 'SYSTEM_MESSAGE',
        content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-02T12:00:00Z sender=${child1} priority=MESSAGE_PRIORITY_HIGH content=Done\n</SYSTEM_MESSAGE>`
      })}\n`
    )

    await observer!.flushForTest!()
    expect(
      evidence.some(
        (ev) =>
          ev.type === 'live' &&
          ev.child.handle.id === child1 &&
          ev.child.description === 'Exact Metadata Role'
      )
    ).toBe(true)
    expect(
      evidence.some(
        (ev) =>
          ev.type === 'ended' &&
          ev.handle.id === child1 &&
          ev.outcome === 'succeeded' &&
          ev.lastMessage === 'Reported via send_message.'
      )
    ).toBe(true)

    // With maxTrackedChildren=1, spawning child2 reclaims completed child1's slot.
    appendFileSync(
      parentTranscript,
      `${JSON.stringify({
        step_index: 3,
        type: 'GENERIC',
        content: `Created the following subagent:\n{\n  "conversationId": "${child2}"\n}`
      })}\n`
    )
    await observer!.flushForTest!()
    expect(translator.subagents.has(child2)).toBe(true)

    // Stop child2, then wake evicted child1 via send_message: old transcript must not replay.
    appendFileSync(
      parentTranscript,
      `${[
        JSON.stringify({
          step_index: 4,
          type: 'PLANNER_RESPONSE',
          tool_calls: [{ name: 'manage_subagents', args: { Action: '"kill_all"' } }]
        }),
        JSON.stringify({
          step_index: 5,
          type: 'PLANNER_RESPONSE',
          tool_calls: [{ name: 'send_message', args: { Recipient: `"${child1}"` } }]
        }),
        JSON.stringify({ step_index: 6, type: 'GENERIC', content: 'Message sent' })
      ].join('\n')}\n`
    )
    const beforeWake = emitted.length
    await observer!.flushForTest!()
    const afterWake = emitted.slice(beforeWake)
    expect(
      afterWake.some(
        (item) =>
          typeof item.params === 'object' &&
          item.params !== null &&
          'type' in item.params &&
          item.params.type === 'status' &&
          'childSessionId' in item.params &&
          item.params.childSessionId === child1 &&
          'state' in item.params &&
          item.params.state === 'working' &&
          'started' in item.params &&
          item.params.started === true
      )
    ).toBe(true)
    expect(
      afterWake.some(
        (item) =>
          typeof item.params === 'object' &&
          item.params !== null &&
          'type' in item.params &&
          item.params.type === 'update' &&
          'childSessionId' in item.params &&
          item.params.childSessionId === child1
      )
    ).toBe(false)

    observer!.dispose()
  })

  it('drains multi-tick unread bytes and preserves multibyte UTF-8 across chunk boundaries', async () => {
    const dir = makeTempBrain()
    const file = join(dir, 'utf8.jsonl')
    const expected = [
      JSON.stringify({ step_index: 0, content: 'Hello 🌍🚀✨ 世界 — テスト 1' }),
      JSON.stringify({ step_index: 1, content: 'Second line 日本語🎉中文한국어 2' }),
      JSON.stringify({ step_index: 2, content: 'Final line ✅🔥 3' })
    ]
    writeFileSync(file, `${expected.join('\n')}\n`, 'utf8')

    const tail = emptyFileTail()
    const drained: string[] = []
    // Small tick & chunk limits force both chunk splits and multi-tick reads without file mtime changing.
    for (let tick = 0; tick < 10 && drained.length < expected.length; tick += 1) {
      drained.push(...(await readAppendedLines(file, tail, 40, 13)))
    }
    expect(drained).toEqual(expected)
    expect(drained.join('\n')).not.toContain('\uFFFD')
  })

  it('delivers resumed Swarm roster and transcript updates after AcpSessionLaneSlot finishes load', async () => {
    const brainDir = makeTempBrain()
    const rootId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
    const workerId = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff'
    mkdirSync(join(brainDir, rootId, '.system_generated', 'swarm'), { recursive: true })
    mkdirSync(join(brainDir, workerId, '.system_generated', 'logs'), { recursive: true })
    writeFileSync(
      join(brainDir, rootId, '.system_generated', 'swarm', 'members.json'),
      JSON.stringify({
        members: {
          worker: {
            conversation_id: workerId,
            role: 'worker',
            phase: 'RUNNING',
            wake_mode: 'working',
            killed: false
          }
        }
      })
    )
    writeFileSync(
      join(brainDir, workerId, '.system_generated', 'logs', 'transcript.jsonl'),
      `${JSON.stringify({ step_index: 0, type: 'PLANNER_RESPONSE', content: 'Resumed output' })}\n`
    )

    const evidence: ReturnType<AcpTimelineTranslator['subagents']['drainEvidence']> = []
    const lane = new AcpStructuredLane({
      sink: {
        tryAppendTransition: (transition) => {
          transition.onPublished?.()
          return { accepted: true as const }
        }
      },
      sessionId: 'orca-session-1',
      agent: 'antigravity',
      agentName: 'Antigravity',
      generation: 'gen-1',
      providerSessionId: rootId,
      dialect: ANTIGRAVITY_ACP_DIALECT,
      logger: { warn: () => {}, error: () => {} },
      onInputAccepted: () => {},
      onFailed: () => {},
      onChildWorkEvidence: (items) => evidence.push(...items)
    })

    const slot = new AcpSessionLaneSlot()
    const launch = {
      args: ['acp'],
      env: {},
      spec: {
        observeChildSessions: (
          input: Parameters<typeof createAntigravityChildSessionObserver>[0]
        ) => createAntigravityChildSessionObserver(input, { brainDir, activePollMs: 50 })
      }
    }

    try {
      slot.open({
        launch,
        lane,
        providerSessionId: rootId,
        attaching: true,
        onReplayOverflow: () => {},
        now: () => 2_000
      })

      // While attaching, nothing is dropped or emitted prematurely.
      expect(lane.translator.subagents.has(workerId)).toBe(false)

      slot.finishLoad()
      await vi.waitFor(() => {
        expect(lane.translator.subagents.has(workerId)).toBe(true)
        expect(
          evidence.some(
            (ev) =>
              ev.type === 'live' && ev.child.handle.id === workerId && ev.child.state === 'working'
          )
        ).toBe(true)
      })
    } finally {
      slot.dispose()
    }
  })

  it('keeps the text of two children that reach the same step index', () => {
    const rootId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
    const written: string[] = []
    const lane = new AcpStructuredLane({
      sink: {
        tryAppendTransition: (transition) => {
          written.push(JSON.stringify(transition.steps))
          transition.onPublished?.()
          return { accepted: true as const }
        }
      },
      sessionId: 'orca-session-1',
      agent: 'antigravity',
      agentName: 'Antigravity',
      generation: 'gen-1',
      providerSessionId: rootId,
      dialect: ANTIGRAVITY_ACP_DIALECT,
      logger: { warn: () => {}, error: () => {} },
      onInputAccepted: () => {},
      onFailed: () => {},
      onChildWorkEvidence: () => {}
    })
    const report = (params: Record<string, unknown>): void =>
      lane.apply(
        lane.translator.notification(
          ANTIGRAVITY_CHILD_UPDATE_METHOD,
          { rootSessionId: rootId, ...params },
          1_000
        )
      )
    for (const [childSessionId, content] of [
      ['child-a', 'ALPHA'],
      ['child-b', 'BRAVO']
    ]) {
      report({ type: 'status', childSessionId, state: 'working', started: true })
      for (const update of buildChildStepUpdates(childSessionId, 0, {
        type: 'PLANNER_RESPONSE',
        content
      })) {
        report({ type: 'update', childSessionId, update })
      }
    }

    expect(written.join('\n')).toContain('ALPHA')
    expect(written.join('\n')).toContain('BRAVO')
  })

  it('drains a newly-stopped Swarm worker final response once and consumes queued invoke labels', async () => {
    const brainDir = makeTempBrain()
    const rootId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
    const workerId = 'cccccccc-dddd-4eee-8fff-111111111111'
    const sub1 = 'dddddddd-1111-4222-8333-444444444444'
    const sub2 = 'eeeeeeee-1111-4222-8333-444444444444'
    const swarmDir = join(brainDir, rootId, '.system_generated', 'swarm')
    const parentLogDir = join(brainDir, rootId, '.system_generated', 'logs')
    const subMetaDir = join(brainDir, rootId, '.system_generated', 'subagents')
    const workerLog = join(brainDir, workerId, '.system_generated', 'logs', 'transcript.jsonl')
    mkdirSync(swarmDir, { recursive: true })
    mkdirSync(parentLogDir, { recursive: true })
    mkdirSync(subMetaDir, { recursive: true })
    mkdirSync(join(brainDir, workerId, '.system_generated', 'logs'), { recursive: true })
    writeFileSync(join(parentLogDir, 'transcript.jsonl'), '')
    writeFileSync(
      join(subMetaDir, `${sub1}.json`),
      JSON.stringify({ subagentDescriptor: { role: 'Metadata Role 1' } })
    )
    writeFileSync(
      join(swarmDir, 'members.json'),
      JSON.stringify({
        members: {
          pinger: {
            conversation_id: workerId,
            role: 'worker',
            phase: 'RUNNING',
            wake_mode: 'working'
          }
        }
      })
    )

    const translator = new AcpTimelineTranslator({
      sessionId: rootId,
      dialect: ANTIGRAVITY_ACP_DIALECT,
      agentName: 'Antigravity'
    })
    translator.openPrompt('turn-1', 1_000)
    const events: ReturnType<AcpTimelineTranslator['notification']> = []
    const evidence: ReturnType<AcpTimelineTranslator['subagents']['drainEvidence']> = []
    const observer = createAntigravityChildSessionObserver(
      {
        launch: { args: ['acp'], env: {} },
        providerSessionId: rootId,
        emit: (method, params) => {
          events.push(...translator.notification(method, params, 2_000))
          evidence.push(...translator.subagents.drainEvidence())
        },
        now: () => 2_000
      },
      { brainDir }
    )
    await observer!.flushForTest!()

    // Worker writes final response/tokens AND transitions to stopped before the next poll.
    writeFileSync(
      workerLog,
      `${JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        input_tokens: 400,
        output_tokens: 25,
        content: 'Final worker summary before stop.'
      })}\n`
    )
    writeFileSync(
      join(swarmDir, 'members.json'),
      JSON.stringify({
        members: {
          pinger: {
            conversation_id: workerId,
            role: 'worker',
            phase: 'KILLED',
            killed: true
          }
        }
      })
    )
    // Two parallel spawns: sub1 has metadata, sub2 relies on the queued invoke label.
    appendFileSync(
      join(parentLogDir, 'transcript.jsonl'),
      `${[
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          tool_calls: [
            { name: 'invoke_subagent', args: { Role: '"Queued Role 1"' } },
            { name: 'invoke_subagent', args: { Role: '"Queued Role 2"' } }
          ]
        }),
        JSON.stringify({
          step_index: 2,
          type: 'GENERIC',
          content: `Created the following subagent:\n{"conversationId": "${sub1}"}`
        }),
        JSON.stringify({
          step_index: 3,
          type: 'GENERIC',
          content: `Created the following subagent:\n{"conversationId": "${sub2}"}`
        })
      ].join('\n')}\n`
    )

    await observer!.flushForTest!()
    const eventCountAfterStop = events.length
    await observer!.flushForTest!()
    expect(events.length).toBe(eventCountAfterStop)
    expect(
      events.some(
        (ev) =>
          ev.type === 'text.delta' &&
          ev.producer?.agentId === workerId &&
          ev.text.includes('Final worker summary before stop.')
      )
    ).toBe(true)
    expect(
      evidence.some(
        (ev) =>
          ev.type === 'ended' &&
          ev.handle.id === workerId &&
          ev.outcome === 'cancelled' &&
          ev.totalTokens === 425
      )
    ).toBe(true)
    expect(
      evidence.some(
        (ev) =>
          ev.type === 'live' &&
          ev.child.handle.id === sub1 &&
          ev.child.description === 'Metadata Role 1'
      )
    ).toBe(true)
    expect(
      evidence.some(
        (ev) =>
          ev.type === 'live' &&
          ev.child.handle.id === sub2 &&
          ev.child.description === 'Queued Role 2'
      )
    ).toBe(true)

    observer!.dispose()
  })
})
