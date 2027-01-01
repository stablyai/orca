import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ANTIGRAVITY_ACP_DIALECT } from '../../acp/acp-dialects/antigravity-dialect'
import { AcpTimelineTranslator } from '../../acp/timeline/acp-timeline-translator'
import { createAntigravityChildSessionObserver } from './antigravity-child-session-observer'

const tempDirs: string[] = []
const lockedFiles: string[] = []

function makeTempBrain(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-agy-resilience-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const file of lockedFiles.splice(0)) {
    try {
      chmodSync(file, 0o600)
    } catch {
      // Ignore cleanup errors.
    }
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('antigravity child observer resilience and reattach invariants', () => {
  it('rehydrates a prior-attachment subagent on live wake without replaying pre-reattach text', async () => {
    const brainDir = makeTempBrain()
    const rootId = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff'
    const childId = '44444444-4444-4444-8444-444444444444'
    const parentLog = join(brainDir, rootId, '.system_generated', 'logs', 'transcript.jsonl')
    const childLog = join(brainDir, childId, '.system_generated', 'logs', 'transcript.jsonl')
    const subMetaDir = join(brainDir, rootId, '.system_generated', 'subagents')
    mkdirSync(join(brainDir, rootId, '.system_generated', 'logs'), { recursive: true })
    mkdirSync(join(brainDir, childId, '.system_generated', 'logs'), { recursive: true })
    mkdirSync(subMetaDir, { recursive: true })

    writeFileSync(
      join(subMetaDir, `${childId}.json`),
      JSON.stringify({ subagentDescriptor: { role: 'Prior Attachment Worker' } })
    )
    writeFileSync(parentLog, `${JSON.stringify({ step_index: 0, type: 'USER_INPUT' })}\n`)
    writeFileSync(
      childLog,
      `${JSON.stringify({ step_index: 0, type: 'PLANNER_RESPONSE', content: 'OLD HISTORICAL TEXT' })}\n`
    )

    const translator = new AcpTimelineTranslator({
      sessionId: rootId,
      dialect: ANTIGRAVITY_ACP_DIALECT,
      agentName: 'Antigravity'
    })
    translator.openPrompt('turn-2', 1_000)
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
    // Seed initial state (pre-reattach child cursor captured without emitting history).
    await observer!.flushForTest!()
    expect(translator.subagents.has(childId)).toBe(false)

    // Parent sends a live follow-up message waking the prior subagent, which writes new work.
    appendFileSync(
      parentLog,
      `${JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        tool_calls: [{ name: 'send_message', args: { Recipient: `"${childId}"` } }]
      })}\n${JSON.stringify({ step_index: 2, type: 'GENERIC', content: 'Message sent' })}\n`
    )
    appendFileSync(
      childLog,
      `${JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', content: 'NEW WAKEUP OUTPUT' })}\n`
    )

    await observer!.flushForTest!()
    expect(
      evidence.some(
        (ev) =>
          ev.type === 'live' &&
          ev.child.handle.id === childId &&
          ev.child.description === 'Prior Attachment Worker'
      )
    ).toBe(true)
    const text = events
      .flatMap((ev) =>
        ev.type === 'text.delta' && ev.producer?.agentId === childId ? [ev.text] : []
      )
      .join('\n')
    expect(text).toContain('NEW WAKEUP OUTPUT')
    expect(text).not.toContain('OLD HISTORICAL TEXT')

    observer!.dispose()
  })

  it.skipIf(process.platform === 'win32')(
    'isolates unreadable child transcript errors so other children still poll and failed final drains retry',
    async () => {
      const brainDir = makeTempBrain()
      const rootId = 'dddddddd-eeee-4fff-8aaa-bbbbbbbbbbbb'
      const workerA = '77777777-7777-4777-8777-777777777777'
      const workerB = '88888888-8888-4888-8888-888888888888'
      const swarmDir = join(brainDir, rootId, '.system_generated', 'swarm')
      const logA = join(brainDir, workerA, '.system_generated', 'logs', 'transcript.jsonl')
      const logB = join(brainDir, workerB, '.system_generated', 'logs', 'transcript.jsonl')
      mkdirSync(swarmDir, { recursive: true })
      mkdirSync(join(brainDir, workerA, '.system_generated', 'logs'), { recursive: true })
      mkdirSync(join(brainDir, workerB, '.system_generated', 'logs'), { recursive: true })

      writeFileSync(
        logA,
        `${JSON.stringify({ step_index: 0, type: 'PLANNER_RESPONSE', content: 'A final output' })}\n`
      )
      chmodSync(logA, 0o000)
      lockedFiles.push(logA)
      writeFileSync(
        logB,
        `${JSON.stringify({ step_index: 0, type: 'PLANNER_RESPONSE', content: 'B live output' })}\n`
      )
      writeFileSync(
        join(swarmDir, 'members.json'),
        JSON.stringify({
          members: {
            a: { conversation_id: workerA, role: 'worker', phase: 'RUNNING', wake_mode: 'working' },
            b: { conversation_id: workerB, role: 'worker', phase: 'RUNNING', wake_mode: 'working' }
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

      // Child B still streamed even though child A's transcript could not be opened.
      expect(
        events.some(
          (ev) =>
            ev.type === 'text.delta' &&
            ev.producer?.agentId === workerB &&
            ev.text.includes('B live output')
        )
      ).toBe(true)

      // Worker A stops while its transcript is still unreadable: stop status is still emitted.
      writeFileSync(
        join(swarmDir, 'members.json'),
        JSON.stringify({
          members: {
            a: { conversation_id: workerA, role: 'worker', phase: 'KILLED', killed: true },
            b: { conversation_id: workerB, role: 'worker', phase: 'RUNNING', wake_mode: 'working' }
          }
        })
      )
      await observer!.flushForTest!()
      expect(
        evidence.some(
          (ev) => ev.type === 'ended' && ev.handle.id === workerA && ev.outcome === 'cancelled'
        )
      ).toBe(true)

      // Once A's transcript becomes readable, the pending final drain succeeds on the next tick.
      chmodSync(logA, 0o600)
      await observer!.flushForTest!()
      expect(
        events.some(
          (ev) =>
            ev.type === 'text.delta' &&
            ev.producer?.agentId === workerA &&
            ev.text.includes('A final output')
        )
      ).toBe(true)

      observer!.dispose()
    }
  )
})
