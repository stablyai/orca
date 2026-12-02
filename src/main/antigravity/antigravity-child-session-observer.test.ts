import { mkdirSync, mkdtempSync, rmSync, writeFileSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp/acp-dialects/antigravity-dialect'
import { AcpTimelineTranslator } from '../acp/timeline/acp-timeline-translator'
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

  it('supports equals-delimited Go flags and falls back to GEMINI_HOME or HOME', () => {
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
})
