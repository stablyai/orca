import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp/acp-dialects/antigravity-dialect'
import { AcpStructuredLane } from '../acp/journal/acp-structured-lane'
import { AcpSessionLaneSlot, createAcpReadingControl } from '../acp/session/acp-session-lane-slot'
import { AcpTimelineTranslator } from '../acp/timeline/acp-timeline-translator'
import { AgentSessionJournal } from '../native-chat/agent-session-journal/store/journal-store'
import { providerTimelineSink } from '../native-chat/agent-session-timeline/provider-timeline-plan'
import { createDeferredStructuredAgentSessionEventSink } from '../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionDatabase
} from '../runtime/agent-session/records/agent-session-record-store-test-harness'
import { createAntigravityChildSessionObserver } from './antigravity-child-session-observer'
import * as transcriptCodec from './antigravity-child-transcript-codec'
import * as swarmMembers from './antigravity-swarm-members'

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

  it('pauses child transcript observer via sink readingControl high-watermark and resumes on drain', async () => {
    vi.useFakeTimers()
    const brainDir = makeTempBrain()
    const stateDirectory = makeTempBrain('orca-agy-db-')
    const rootId = '11111111-bbbb-4ccc-8ddd-000000000011'
    const workerA = '22222222-bbbb-4ccc-8ddd-000000000011'
    const workerB = '33333333-bbbb-4ccc-8ddd-000000000011'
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
      `${Array.from({ length: 10 }, (_, idx) =>
        JSON.stringify({ step_index: idx, type: 'PLANNER_RESPONSE', content: `SINK-A-${idx}` })
      ).join('\n')}\n`
    )
    writeFileSync(
      join(brainDir, workerB, '.system_generated', 'logs', 'transcript.jsonl'),
      `${Array.from({ length: 4 }, (_, idx) =>
        JSON.stringify({ step_index: idx, type: 'PLANNER_RESPONSE', content: `SINK-B-${idx}` })
      ).join('\n')}\n`
    )

    const database = await openTestAgentSessionDatabase(stateDirectory)
    const journal = await AgentSessionJournal.open({
      database,
      identity: {
        sessionId: 'orca-session-sink-bp',
        workspaceId: 'ws-1',
        hostId: 'local',
        agent: 'antigravity',
        providerHandle: { transport: 'acp', agent: 'antigravity', nativeId: rootId }
      }
    })
    const deferredSink = createDeferredStructuredAgentSessionEventSink({
      sessionId: 'orca-session-sink-bp',
      logger: { warn: () => {}, error: () => {} },
      watermarks: { pauseQueuedOperations: 2, lowQueuedOperations: 1 }
    })
    const timelineSink = providerTimelineSink(deferredSink.sink)!
    const lane = new AcpStructuredLane({
      sink: timelineSink,
      sessionId: 'orca-session-sink-bp',
      agent: 'antigravity',
      agentName: 'Antigravity',
      generation: 'gen-1',
      providerSessionId: rootId,
      dialect: ANTIGRAVITY_ACP_DIALECT,
      logger: { warn: () => {}, error: () => {} },
      onInputAccepted: () => {},
      onFailed: () => {}
    })
    const slot = new AcpSessionLaneSlot()
    const connection = { pauseReading: vi.fn(), resumeReading: vi.fn() }
    const unbindReadingControl = deferredSink.sink.bindReadingControl?.(
      createAcpReadingControl(connection, lane, (paused) => slot.setReadingPaused(paused))
    )

    let emitCalls = 0
    let readyForTest: Promise<void> | undefined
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
        expect(deferredSink.state().backpressured).toBe(true)
      })
      expect(connection.pauseReading).toHaveBeenCalledTimes(1)
      const pausedEmits = emitCalls
      expect(pausedEmits).toBeLessThan(8)

      // Advancing timers while sink is backpressured must not emit further child updates.
      await vi.advanceTimersByTimeAsync(5_000)
      expect(emitCalls).toBe(pausedEmits)

      // Bind real SQLite journal so queued ops drain below lowQueuedOperations=1 and resume.
      deferredSink.bind({ journal, fence: 1, publish: () => {} })
      await vi.waitFor(() => {
        expect(connection.resumeReading).toHaveBeenCalled()
        expect(emitCalls).toBeGreaterThanOrEqual(16)
      })
      await deferredSink.drained()
      const saved: string[] = []
      await journal.reads.visitItems({ kinds: ['message'] }, (_id, _seq, body) => {
        saved.push(JSON.stringify(body))
      })
      const persisted = saved.join('\n')
      expect(persisted).toContain('SINK-A-9')
      expect(persisted).toContain('SINK-B-3')
      expect(deferredSink.state().backpressured).toBe(false)
    } finally {
      unbindReadingControl?.()
      slot.dispose()
      deferredSink.close()
      await journal.close()
      await closeTestAgentSessionDatabase(stateDirectory)
    }
  })

  it('reconciles vanished swarm members and avoids 1s reparse loops on a full idle roster', async () => {
    vi.useFakeTimers()
    const brainDir = makeTempBrain()
    const rootId = '11111111-cccc-4ddd-8eee-000000000002'
    const workerA = '22222222-cccc-4ddd-8eee-000000000002'
    const workerB = '33333333-cccc-4ddd-8eee-000000000002'
    const workerC = '44444444-cccc-4ddd-8eee-000000000002'
    const swarmDir = join(brainDir, rootId, '.system_generated', 'swarm')
    mkdirSync(swarmDir, { recursive: true })
    for (const id of [workerA, workerB, workerC]) {
      mkdirSync(join(brainDir, id, '.system_generated', 'logs'), { recursive: true })
    }
    writeFileSync(
      join(brainDir, workerA, '.system_generated', 'logs', 'transcript.jsonl'),
      `${JSON.stringify({ step_index: 0, type: 'PLANNER_RESPONSE', content: 'A final line' })}\n`
    )
    writeFileSync(
      join(swarmDir, 'members.json'),
      JSON.stringify({
        members: {
          a: { conversation_id: workerA, role: 'worker', phase: 'RUNNING', wake_mode: 'mentions' },
          b: { conversation_id: workerB, role: 'worker', phase: 'RUNNING', wake_mode: 'mentions' },
          c: { conversation_id: workerC, role: 'worker', phase: 'RUNNING', wake_mode: 'mentions' }
        }
      })
    )

    const translator = new AcpTimelineTranslator({
      sessionId: rootId,
      dialect: ANTIGRAVITY_ACP_DIALECT,
      agentName: 'Antigravity'
    })
    translator.openPrompt('turn-1', 1_000)
    const evidence: ReturnType<AcpTimelineTranslator['subagents']['drainEvidence']> = []
    let clock = 1_000
    const readSpy = vi.spyOn(swarmMembers, 'readSwarmMembersFile')
    const observer = createAntigravityChildSessionObserver(
      {
        launch: { args: ['acp'], env: {} },
        providerSessionId: rootId,
        emit: (method, params) => {
          translator.notification(method, params, clock)
          evidence.push(...translator.subagents.drainEvidence())
        },
        now: () => clock
      },
      { brainDir, maxTrackedChildren: 2, activePollMs: 1_000, idleSwarmPollMs: 3_000 }
    )

    try {
      await observer!.readyForTest
      await vi.waitFor(() => {
        expect(translator.subagents.has(workerA)).toBe(true)
        expect(translator.subagents.has(workerB)).toBe(true)
      })
      expect(translator.subagents.has(workerC)).toBe(false)

      // Move past PENDING_SPAWN_WINDOW_MS and let one tick settle onto idleSwarmPollMs (3_000ms).
      clock = 30_000
      await vi.advanceTimersByTimeAsync(1_000)
      await vi.waitFor(() => {
        expect(vi.getTimerCount()).toBe(1)
      })
      const callsAfterSettling = readSpy.mock.calls.length

      // For 2.5s (< idleSwarmPollMs), NO 1s active poll fires even though workerC is blocked.
      await vi.advanceTimersByTimeAsync(2_500)
      expect(readSpy.mock.calls.length).toBe(callsAfterSettling)

      // At 3.0s, the idle poll reads members.json once and settles the unchanged cache without reparsing.
      await vi.advanceTimersByTimeAsync(500)
      await vi.waitFor(() => {
        expect(readSpy.mock.calls.length).toBe(callsAfterSettling + 1)
        expect(vi.getTimerCount()).toBe(1)
      })
      const idle = await readSpy.mock.results.at(-1)?.value
      expect(idle).toMatchObject({ kind: 'unchanged' })
      expect(idle?.stat?.contentHash).toBeUndefined()

      // Snapshot omits workerA (vanished) while keeping B and C: A stops & drains, admitting C.
      writeFileSync(
        join(swarmDir, 'members.json'),
        JSON.stringify({
          members: {
            b: {
              conversation_id: workerB,
              role: 'worker',
              phase: 'RUNNING',
              wake_mode: 'mentions'
            },
            c: { conversation_id: workerC, role: 'worker', phase: 'RUNNING', wake_mode: 'working' }
          }
        })
      )
      await observer!.flushForTest!()
      expect(
        evidence.some(
          (ev) => ev.type === 'ended' && ev.handle.id === workerA && ev.outcome === 'cancelled'
        )
      ).toBe(true)
      expect(translator.subagents.has(workerC)).toBe(true)
    } finally {
      observer!.dispose()
    }
  })

  it('prunes failed invoke_subagent labels and correlates successful spawns without shifting', async () => {
    const brainDir = makeTempBrain()
    const rootId = '11111111-dddd-4eee-8fff-000000000003'
    const childA = '22222222-dddd-4eee-8fff-000000000003'
    const childB = '33333333-dddd-4eee-8fff-000000000003'
    const parentLog = join(brainDir, rootId, '.system_generated', 'logs', 'transcript.jsonl')
    mkdirSync(join(brainDir, rootId, '.system_generated', 'logs'), { recursive: true })
    writeFileSync(parentLog, '')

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

    try {
      await observer!.flushForTest!()

      // Same-turn multi-tool + failed invoke before a successful invoke, then 80 failed invokes, then a good turn.
      const manyFailedCalls = Array.from({ length: 80 }, (_, idx) => ({
        name: 'invoke_subagent',
        args: { Role: `"Overflow Fail ${idx}"` }
      }))
      appendFileSync(
        parentLog,
        `${[
          JSON.stringify({
            step_index: 1,
            type: 'PLANNER_RESPONSE',
            tool_calls: [
              { name: 'read_file', args: { Path: '"/tmp/notes.md"' } },
              { name: 'invoke_subagent', args: { Role: '"Failed Role 1"' } },
              { name: 'invoke_subagent', args: { Role: '"Good Role 2"' } }
            ]
          }),
          JSON.stringify({
            step_index: 2,
            type: 'GENERIC',
            content: 'File contents'
          }),
          JSON.stringify({
            step_index: 3,
            type: 'GENERIC',
            status: 'ERROR',
            content: 'Error: unknown subagent type'
          }),
          JSON.stringify({
            step_index: 4,
            type: 'GENERIC',
            content: `Created the following subagent:\n{"conversationId": "${childA}"}`
          }),
          JSON.stringify({
            step_index: 5,
            type: 'PLANNER_RESPONSE',
            tool_calls: manyFailedCalls
          }),
          JSON.stringify({
            step_index: 100,
            type: 'PLANNER_RESPONSE',
            tool_calls: [{ name: 'invoke_subagent', args: { Role: '"Good Role 4"' } }]
          }),
          JSON.stringify({
            step_index: 101,
            type: 'GENERIC',
            content: `Created the following subagent:\n{"conversationId": "${childB}"}`
          })
        ].join('\n')}\n`
      )

      await observer!.flushForTest!()
      expect(
        evidence.some(
          (ev) =>
            ev.type === 'live' &&
            ev.child.handle.id === childA &&
            ev.child.description === 'Good Role 2'
        )
      ).toBe(true)
      expect(
        evidence.some(
          (ev) =>
            ev.type === 'live' &&
            ev.child.handle.id === childB &&
            ev.child.description === 'Good Role 4'
        )
      ).toBe(true)
    } finally {
      observer!.dispose()
    }
  })

  it('completes a subagent when child-message arrives on a later tick after turnEnded was already drained', async () => {
    const brainDir = makeTempBrain()
    const rootId = '11111111-ffff-4aaa-8bbb-000000000005'
    const childId = '22222222-ffff-4aaa-8bbb-000000000005'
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

    try {
      await observer!.flushForTest!()

      // Tick N: child spawns and finishes its turn (turnEnded=true) before parent receives reply.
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
          content: 'Finished work.'
        })}\n`
      )
      await observer!.flushForTest!()
      expect(evidence.some((ev) => ev.type === 'ended' && ev.handle.id === childId)).toBe(false)

      // Tick N+1: parent logs child-message while child transcript has zero new bytes.
      appendFileSync(
        parentLog,
        `${JSON.stringify({
          step_index: 2,
          type: 'SYSTEM_MESSAGE',
          content: `<SYSTEM_MESSAGE>\n[Message] sender=${childId} content=Finished work.\n</SYSTEM_MESSAGE>`
        })}\n`
      )
      await observer!.flushForTest!()
      expect(
        evidence.some(
          (ev) => ev.type === 'ended' && ev.handle.id === childId && ev.outcome === 'succeeded'
        )
      ).toBe(true)
    } finally {
      observer!.dispose()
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

  it('does not reset an armed poll timer when qualifying root tool updates stream continuously', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const brainDir = makeTempBrain()
    const rootId = '11111111-eeee-4fff-8aaa-000000000004'
    const childId = '22222222-eeee-4fff-8aaa-000000000004'
    const parentLog = join(brainDir, rootId, '.system_generated', 'logs', 'transcript.jsonl')
    mkdirSync(join(brainDir, rootId, '.system_generated', 'logs'), { recursive: true })
    writeFileSync(parentLog, '')

    const translator = new AcpTimelineTranslator({
      sessionId: rootId,
      dialect: ANTIGRAVITY_ACP_DIALECT,
      agentName: 'Antigravity'
    })
    translator.openPrompt('turn-1', 1_000)
    let clock = 1_000
    const observer = createAntigravityChildSessionObserver(
      {
        launch: { args: ['acp'], env: {} },
        providerSessionId: rootId,
        emit: (method, params) => {
          translator.notification(method, params, clock)
        },
        now: () => clock
      },
      { brainDir, activePollMs: 1_000 }
    )

    try {
      await observer!.readyForTest
      observer!.observeUpdate({ sessionUpdate: 'tool_call', name: 'invoke_subagent' })
      // Wait for the initial tick's fs reads to finish and arm the 1_000ms timer.
      await vi.waitFor(() => {
        expect(vi.getTimerCount()).toBe(1)
      })

      appendFileSync(
        parentLog,
        `${JSON.stringify({
          step_index: 1,
          type: 'GENERIC',
          content: `Created the following subagent:\n{"conversationId": "${childId}"}`
        })}\n`
      )

      // Stream qualifying root tool updates every 250ms across 1_000ms without a >1s quiet gap.
      // Because only setTimeout/clearTimeout are faked, a reset timer at t=1_000ms will never fire during waitFor.
      for (const delta of [250, 250, 250, 250]) {
        clock += delta
        await vi.advanceTimersByTimeAsync(delta)
        observer!.observeUpdate({ sessionUpdate: 'tool_call_update', name: 'invoke_subagent' })
      }

      await vi.waitFor(() => {
        expect(translator.subagents.has(childId)).toBe(true)
      })
    } finally {
      observer!.dispose()
    }
  })

  it('preserves final-drain retry when a vanished swarm transcript temporarily fails stat and bounds permanent deletion', async () => {
    const brainDir = makeTempBrain()
    const rootId = '11111111-aaaa-4fff-8bbb-000000000007'
    const workerA = '22222222-aaaa-4fff-8bbb-000000000007'
    const workerB = '33333333-aaaa-4fff-8bbb-000000000007'
    const workerC = '44444444-aaaa-4fff-8bbb-000000000007'
    const swarmDir = join(brainDir, rootId, '.system_generated', 'swarm')
    const logA = join(brainDir, workerA, '.system_generated', 'logs', 'transcript.jsonl')
    const logB = join(brainDir, workerB, '.system_generated', 'logs', 'transcript.jsonl')
    mkdirSync(swarmDir, { recursive: true })
    mkdirSync(join(brainDir, workerA, '.system_generated', 'logs'), { recursive: true })
    mkdirSync(join(brainDir, workerB, '.system_generated', 'logs'), { recursive: true })
    mkdirSync(join(brainDir, workerC, '.system_generated', 'logs'), { recursive: true })

    writeFileSync(
      logA,
      `${JSON.stringify({ step_index: 0, type: 'PLANNER_RESPONSE', content: 'A initial' })}\n`
    )
    writeFileSync(
      logB,
      `${JSON.stringify({ step_index: 0, type: 'PLANNER_RESPONSE', content: 'B initial' })}\n`
    )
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
    const observer = createAntigravityChildSessionObserver(
      {
        launch: { args: ['acp'], env: {} },
        providerSessionId: rootId,
        emit: (method, params) => {
          events.push(...translator.notification(method, params, 2_000))
        },
        now: () => 2_000
      },
      { brainDir, maxTrackedChildren: 1 }
    )

    try {
      await observer!.flushForTest!()
      expect(translator.subagents.has(workerA)).toBe(true)

      // Worker A vanishes while its transcript temporarily fails stat() (observed=false).
      appendFileSync(
        logA,
        `${JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', content: 'A recovered final' })}\n`
      )
      const hiddenLogA = `${logA}.hidden`
      renameSync(logA, hiddenLogA)
      writeFileSync(join(swarmDir, 'members.json'), JSON.stringify({ members: {} }))
      await observer!.flushForTest!()

      // Once transcript is observable again, the preserved final drain emits the final bytes.
      renameSync(hiddenLogA, logA)
      await observer!.flushForTest!()
      expect(
        events.some(
          (ev) =>
            ev.type === 'text.delta' &&
            ev.producer?.agentId === workerA &&
            ev.text.includes('A recovered final')
        )
      ).toBe(true)

      // Now track B, then permanently delete B's transcript as B vanishes and C arrives (maxTracked=1):
      // bounded retries must eventually clear needsFinalDrain so C can evict B instead of spinning forever.
      writeFileSync(
        join(swarmDir, 'members.json'),
        JSON.stringify({
          members: {
            b: { conversation_id: workerB, role: 'worker', phase: 'RUNNING', wake_mode: 'working' }
          }
        })
      )
      await observer!.flushForTest!()
      expect(translator.subagents.has(workerB)).toBe(true)

      rmSync(logB, { force: true })
      writeFileSync(
        join(swarmDir, 'members.json'),
        JSON.stringify({
          members: {
            c: { conversation_id: workerC, role: 'worker', phase: 'RUNNING', wake_mode: 'working' }
          }
        })
      )
      for (let tick = 0; tick < 6; tick += 1) {
        await observer!.flushForTest!()
      }
      expect(translator.subagents.has(workerC)).toBe(true)
    } finally {
      observer!.dispose()
    }
  })
})
