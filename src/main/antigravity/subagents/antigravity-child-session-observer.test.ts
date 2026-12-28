import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ANTIGRAVITY_ACP_DIALECT } from '../../acp/acp-dialects/antigravity-dialect'
import { AcpTimelineTranslator } from '../../acp/timeline/acp-timeline-translator'
import { emptyFileTail, readAppendedLines } from '../transcripts/antigravity-brain-paths'
import {
  createAntigravityChildSessionObserver,
  isSafeAntigravityConversationId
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
})
