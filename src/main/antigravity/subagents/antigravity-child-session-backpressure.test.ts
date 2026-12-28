import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ANTIGRAVITY_ACP_DIALECT } from '../../acp/acp-dialects/antigravity-dialect'
import { AcpStructuredLane } from '../../acp/journal/acp-structured-lane'
import { AcpSessionLaneSlot } from '../../acp/session/acp-session-lane-slot'
import { AcpTimelineTranslator } from '../../acp/timeline/acp-timeline-translator'
import { createAntigravityChildSessionObserver } from './antigravity-child-session-observer'
import * as transcriptCodec from './antigravity-child-transcript-codec'

const tempDirs: string[] = []

function makeTempBrain(prefix = 'orca-agy-bp-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('antigravity child observer backpressure, roster, label, and timer invariants', () => {
  it('pauses child transcript emission on lane backpressure and catches up cleanly on resume', async () => {
    vi.useFakeTimers()
    const brainDir = makeTempBrain()
    const rootId = '11111111-aaaa-4bbb-8ccc-000000000001'
    const workerA = '22222222-aaaa-4bbb-8ccc-000000000001'
    const workerB = '33333333-aaaa-4bbb-8ccc-000000000001'
    const swarmDir = join(brainDir, rootId, '.system_generated', 'swarm')
    mkdirSync(swarmDir, { recursive: true })
    mkdirSync(join(brainDir, workerA, '.system_generated', 'logs'), { recursive: true })
    mkdirSync(join(brainDir, workerB, '.system_generated', 'logs'), { recursive: true })

    writeFileSync(
      join(swarmDir, 'members.json'),
      JSON.stringify({
        members: {
          a: { conversation_id: workerA, role: 'worker', phase: 'RUNNING', wake_mode: 'working' },
          b: { conversation_id: workerB, role: 'worker', phase: 'RUNNING', wake_mode: 'working' }
        }
      })
    )
    writeFileSync(
      join(brainDir, workerA, '.system_generated', 'logs', 'transcript.jsonl'),
      `${Array.from({ length: 8 }, (_, idx) =>
        JSON.stringify({ step_index: idx, type: 'PLANNER_RESPONSE', content: `A-STEP-${idx}` })
      ).join('\n')}\n`
    )
    writeFileSync(
      join(brainDir, workerB, '.system_generated', 'logs', 'transcript.jsonl'),
      `${Array.from({ length: 4 }, (_, idx) =>
        JSON.stringify({ step_index: idx, type: 'PLANNER_RESPONSE', content: `B-STEP-${idx}` })
      ).join('\n')}\n`
    )

    let backpressured = false
    let tripBackpressure = true
    let acceptedTransitions = 0
    const writtenSteps: string[] = []
    const lane = new AcpStructuredLane({
      sink: {
        tryAppendTransition: (transition) => {
          if (backpressured) {
            return { accepted: false as const, reason: 'backpressure' as const }
          }
          acceptedTransitions += 1
          writtenSteps.push(JSON.stringify(transition.steps))
          transition.onPublished?.()
          if (tripBackpressure && acceptedTransitions >= 3) {
            backpressured = true
          }
          return { accepted: true as const }
        }
      },
      sessionId: 'orca-session-bp',
      agent: 'antigravity',
      agentName: 'Antigravity',
      generation: 'gen-1',
      providerSessionId: rootId,
      dialect: ANTIGRAVITY_ACP_DIALECT,
      logger: { warn: () => {}, error: () => {} },
      onInputAccepted: () => {},
      onFailed: () => {}
    })

    let emitCalls = 0
    let readyForTest: Promise<void> | undefined
    const slot = new AcpSessionLaneSlot()
    const launch = {
      args: ['acp'],
      env: {},
      spec: {
        observeChildSessions: (
          input: Parameters<typeof createAntigravityChildSessionObserver>[0]
        ) => {
          const observer = createAntigravityChildSessionObserver(
            {
              ...input,
              emit: (method, params) => {
                emitCalls += 1
                input.emit(method, params)
              }
            },
            { brainDir, activePollMs: 1_000 }
          )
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
        attaching: false,
        onReplayOverflow: () => {},
        now: () => 2_000
      })

      await readyForTest
      await vi.waitFor(() => {
        expect(backpressured).toBe(true)
      })
      const emitsWhenPaused = emitCalls
      expect(emitsWhenPaused).toBeLessThan(10)

      // Advancing past multiple poll intervals while paused must not emit or read more updates.
      await vi.advanceTimersByTimeAsync(5_000)
      expect(emitCalls).toBe(emitsWhenPaused)

      // Release backpressure and retry the lane: remaining updates catch up with zero loss.
      tripBackpressure = false
      backpressured = false
      lane.retry()
      await vi.waitFor(() => {
        const combined = writtenSteps.join('\n')
        expect(combined).toContain('A-STEP-7')
        expect(combined).toContain('B-STEP-3')
      })
    } finally {
      slot.dispose()
    }
  })

  it('keeps a replied subagent working after a failed post-reply read until final bytes drain', async () => {
    const brainDir = makeTempBrain()
    const rootId = '11111111-ffff-4aaa-8bbb-000000000006'
    const childId = '22222222-ffff-4aaa-8bbb-000000000006'
    const parentLog = join(brainDir, rootId, '.system_generated', 'logs', 'transcript.jsonl')
    const childLog = join(brainDir, childId, '.system_generated', 'logs', 'transcript.jsonl')
    mkdirSync(join(brainDir, rootId, '.system_generated', 'logs'), { recursive: true })
    mkdirSync(join(brainDir, childId, '.system_generated', 'logs'), { recursive: true })
    writeFileSync(parentLog, '')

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

    try {
      await observer!.flushForTest!()

      // Tick 1: child finishes an earlier step (turnEnded=true) before replying.
      appendFileSync(
        parentLog,
        `${JSON.stringify({
          step_index: 1,
          type: 'GENERIC',
          content: `Created the following subagent:\n{"conversationId": "${childId}"}`
        })}\n`
      )
      writeFileSync(
        childLog,
        `${JSON.stringify({
          step_index: 0,
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          content: 'Initial response.'
        })}\n`
      )
      await observer!.flushForTest!()
      expect(evidence.some((ev) => ev.type === 'ended' && ev.handle.id === childId)).toBe(false)

      // Tick 2: child appends final bytes and replies, while transcript reads transiently fail.
      appendFileSync(
        childLog,
        `${JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          content: 'Final reply bytes after transient read error.'
        })}\n`
      )
      appendFileSync(
        parentLog,
        `${JSON.stringify({
          step_index: 2,
          type: 'SYSTEM_MESSAGE',
          content: `<SYSTEM_MESSAGE>\n[Message] sender=${childId} content=Done\n</SYSTEM_MESSAGE>`
        })}\n`
      )
      const drainSpy = vi
        .spyOn(transcriptCodec, 'drainChildTranscript')
        .mockRejectedValueOnce(new Error('EACCES'))
        .mockRejectedValueOnce(new Error('EACCES'))
      await observer!.flushForTest!()
      // Child must stay working because the post-reply transcript read failed.
      expect(evidence.some((ev) => ev.type === 'ended' && ev.handle.id === childId)).toBe(false)

      // Tick 3: flushAllPending runs BEFORE child poll; read is still failing -> must NOT complete early.
      drainSpy.mockRejectedValueOnce(new Error('EACCES'))
      await observer!.flushForTest!()
      expect(evidence.some((ev) => ev.type === 'ended' && ev.handle.id === childId)).toBe(false)

      // Tick 4: stat() fails (swallowed by readAppendedLinesResult as observed=false) -> must NOT complete early.
      const hiddenChildLog = `${childLog}.hidden`
      renameSync(childLog, hiddenChildLog)
      await observer!.flushForTest!()
      expect(evidence.some((ev) => ev.type === 'ended' && ev.handle.id === childId)).toBe(false)

      // Tick 5: transcript becomes observable & readable -> final bytes drain and then child completes.
      renameSync(hiddenChildLog, childLog)
      await observer!.flushForTest!()
      expect(
        events.some(
          (ev) =>
            ev.type === 'text.delta' &&
            ev.producer?.agentId === childId &&
            ev.text.includes('Final reply bytes after transient read error.')
        )
      ).toBe(true)
      expect(
        evidence.some(
          (ev) => ev.type === 'ended' && ev.handle.id === childId && ev.outcome === 'succeeded'
        )
      ).toBe(true)
    } finally {
      observer!.dispose()
    }
  })
})
