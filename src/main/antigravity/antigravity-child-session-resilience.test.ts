import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp/acp-dialects/antigravity-dialect'
import { AcpStructuredLane } from '../acp/journal/acp-structured-lane'
import { AcpSessionLaneSlot } from '../acp/session/acp-session-lane-slot'
import { AcpTimelineTranslator } from '../acp/timeline/acp-timeline-translator'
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
  it('admits newly-stopped live Swarm workers and prioritizes tracked updates before new admissions', async () => {
    const brainDir = makeTempBrain()
    const rootId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
    const workerA = '11111111-1111-4111-8111-111111111111'
    const workerB = '22222222-2222-4222-8222-222222222222'
    const fastWorker = '33333333-3333-4333-8333-333333333333'
    const swarmDir = join(brainDir, rootId, '.system_generated', 'swarm')
    mkdirSync(swarmDir, { recursive: true })
    mkdirSync(join(brainDir, workerA, '.system_generated', 'logs'), { recursive: true })
    mkdirSync(join(brainDir, workerB, '.system_generated', 'logs'), { recursive: true })
    mkdirSync(join(brainDir, fastWorker, '.system_generated', 'logs'), { recursive: true })

    writeFileSync(
      join(swarmDir, 'members.json'),
      JSON.stringify({
        members: {
          a: { conversation_id: workerA, role: 'worker', phase: 'RUNNING', wake_mode: 'working' }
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
      { brainDir, maxTrackedChildren: 1 }
    )
    await observer!.flushForTest!()
    expect(translator.subagents.has(workerA)).toBe(true)

    // Snapshot lists new working B BEFORE stopped A; A must update & drain first so B is admitted.
    writeFileSync(
      join(swarmDir, 'members.json'),
      JSON.stringify({
        members: {
          b: { conversation_id: workerB, role: 'worker', phase: 'RUNNING', wake_mode: 'working' },
          a: { conversation_id: workerA, role: 'worker', phase: 'KILLED', killed: true }
        }
      })
    )
    await observer!.flushForTest!()
    expect(translator.subagents.has(workerB)).toBe(true)

    // Worker B stops and fastWorker starts & stops in the same live snapshot -> fastWorker still drains.
    writeFileSync(
      join(brainDir, fastWorker, '.system_generated', 'logs', 'transcript.jsonl'),
      `${JSON.stringify({
        step_index: 0,
        type: 'PLANNER_RESPONSE',
        input_tokens: 120,
        output_tokens: 30,
        content: 'Fast worker completed before poll.'
      })}\n`
    )
    writeFileSync(
      join(swarmDir, 'members.json'),
      JSON.stringify({
        members: {
          b: { conversation_id: workerB, role: 'worker', phase: 'KILLED', killed: true },
          fast: { conversation_id: fastWorker, role: 'worker', phase: 'KILLED', killed: true }
        }
      })
    )
    await observer!.flushForTest!()
    expect(
      events.some(
        (ev) =>
          ev.type === 'text.delta' &&
          ev.producer?.agentId === fastWorker &&
          ev.text.includes('Fast worker completed before poll.')
      )
    ).toBe(true)
    expect(
      evidence.some(
        (ev) =>
          ev.type === 'ended' &&
          ev.handle.id === fastWorker &&
          ev.outcome === 'cancelled' &&
          ev.totalTokens === 150
      )
    ).toBe(true)

    observer!.dispose()
  })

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

  it('seeds parent cursor at attach start so a live invoke_subagent written before finishLoad is observed', async () => {
    const brainDir = makeTempBrain()
    const rootId = 'cccccccc-dddd-4eee-8fff-aaaaaaaaaaaa'
    const oldChild = '55555555-5555-4555-8555-555555555555'
    const newChild = '66666666-6666-4666-8666-666666666666'
    const parentLog = join(brainDir, rootId, '.system_generated', 'logs', 'transcript.jsonl')
    mkdirSync(join(brainDir, rootId, '.system_generated', 'logs'), { recursive: true })
    writeFileSync(
      parentLog,
      `${JSON.stringify({
        step_index: 0,
        type: 'GENERIC',
        content: `Created the following subagent:\n{"conversationId": "${oldChild}"}`
      })}\n`
    )

    const lane = new AcpStructuredLane({
      sink: {
        tryAppendTransition: (transition) => {
          transition.onPublished?.()
          return { accepted: true as const }
        }
      },
      sessionId: 'orca-session-attach',
      agent: 'antigravity',
      agentName: 'Antigravity',
      generation: 'gen-1',
      providerSessionId: rootId,
      dialect: ANTIGRAVITY_ACP_DIALECT,
      logger: { warn: () => {}, error: () => {} },
      onInputAccepted: () => {},
      onFailed: () => {}
    })

    let readyForTest: Promise<void> | undefined
    const slot = new AcpSessionLaneSlot()
    const launch = {
      args: ['acp'],
      env: {},
      spec: {
        observeChildSessions: (
          input: Parameters<typeof createAntigravityChildSessionObserver>[0]
        ) => {
          const observer = createAntigravityChildSessionObserver(input, {
            brainDir,
            activePollMs: 50
          })
          readyForTest = observer?.readyForTest
          return observer
        }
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

      await readyForTest

      appendFileSync(
        parentLog,
        `${JSON.stringify({
          step_index: 1,
          type: 'GENERIC',
          content: `Created the following subagent:\n{"conversationId": "${newChild}"}`
        })}\n`
      )
      slot.observeChildUpdate({ sessionUpdate: 'tool_call', name: 'invoke_subagent' }, false)
      expect(lane.translator.subagents.has(newChild)).toBe(false)

      slot.finishLoad()
      await vi.waitFor(() => {
        expect(lane.translator.subagents.has(newChild)).toBe(true)
      })
      expect(lane.translator.subagents.has(oldChild)).toBe(false)
    } finally {
      slot.dispose()
    }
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
