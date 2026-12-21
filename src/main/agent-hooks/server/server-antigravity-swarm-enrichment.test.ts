import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'
import {
  enrichAntigravitySwarmHookEvent,
  prefetchAntigravitySwarmForHook,
  readSwarmSnapshotForConversation,
  withPrefetchedAntigravitySwarmSnapshot
} from './server-antigravity-swarm-enrichment'
import { ServerHookTranscriptPrefetch } from './server-hook-transcript-prefetch'
import { createHookListenerState } from '../../../shared/agent-hook-listener/listener-state'

it('enriches Antigravity coordinator model and active Swarm workers while hiding sleeping, killed, stopped, and role workers', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-agy-swarm-enrich-'))
  try {
    const coordId = '11111111-1111-4111-8111-111111111111'
    const workingId = '22222222-2222-4222-8222-222222222222'
    const waitingId = '33333333-3333-4333-8333-333333333333'
    const approvalId = '44444444-4444-4444-8444-444444444444'
    const killedId = '55555555-5555-4555-8555-555555555555'
    const monitorId = '66666666-6666-4666-8666-666666666666'

    const swarmDir = join(dir, 'brain', coordId, '.system_generated', 'swarm')
    mkdirSync(swarmDir, { recursive: true })
    writeFileSync(
      join(swarmDir, 'members.json'),
      JSON.stringify({
        title: 'Build Swarm',
        members: {
          coordinator: {
            conversation_id: coordId,
            model: 'gemini-3.5-pro',
            role: 'coordinator'
          },
          'core-data': {
            conversation_id: workingId,
            model: 'gemini-3.5-pro',
            role: 'worker'
          },
          'idle-sleeper': {
            conversation_id: waitingId,
            model: 'gemini-3.5-flash',
            role: 'worker',
            wait_since: 1
          },
          'needs-approval': {
            conversation_id: approvalId,
            model: 'gemini-3.5-pro',
            role: 'worker'
          },
          'finished-worker': {
            conversation_id: killedId,
            model: 'gemini-3.5-flash',
            role: 'worker',
            killed: true
          },
          monitor: {
            conversation_id: monitorId,
            model: 'gemini-3.5-flash',
            role: 'monitor'
          }
        }
      })
    )

    const writeTranscript = (convId: string, lines: unknown[]) => {
      const logsDir = join(dir, 'brain', convId, '.system_generated', 'logs')
      mkdirSync(logsDir, { recursive: true })
      writeFileSync(
        join(logsDir, 'transcript.jsonl'),
        `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`
      )
    }

    writeTranscript(workingId, [
      {
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        tool_calls: [
          {
            name: 'run_command',
            args: { CommandLine: 'pnpm test', toolSummary: 'Run unit tests' }
          }
        ]
      }
    ])
    writeTranscript(waitingId, [
      {
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        tool_calls: [{ name: 'swarm_wait', args: { since: 1 } }]
      },
      { type: 'GENERIC', status: 'DONE' }
    ])
    writeTranscript(approvalId, [
      {
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        tool_calls: [{ name: 'ask_permission', args: { Action: 'Run deploy' } }]
      }
    ])
    writeTranscript(monitorId, [
      {
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        tool_calls: [{ name: 'read_board', args: { since: 1 } }]
      }
    ])

    const coordTranscriptPath = join(
      dir,
      'brain',
      coordId,
      '.system_generated',
      'logs',
      'transcript.jsonl'
    )
    const baseEvent: AgentHookEventPayload = {
      paneKey: 'tab-1:11111111-1111-4111-8111-111111111111',
      source: 'antigravity',
      connectionId: null,
      providerSession: { key: 'conversation_id', id: coordId, transcriptPath: coordTranscriptPath },
      payload: {
        state: 'working',
        prompt: '/swarm build',
        agentType: 'antigravity',
        subagents: [
          {
            id: waitingId,
            description: 'idle-sleeper',
            state: 'working',
            startedAt: 100
          }
        ]
      }
    }

    const snapshot = await readSwarmSnapshotForConversation(coordId, coordTranscriptPath, {
      userHome: dir,
      now: 1_700_000_000_000
    })
    expect(snapshot).not.toBeNull()

    const enriched = withPrefetchedAntigravitySwarmSnapshot(snapshot, () =>
      enrichAntigravitySwarmHookEvent(baseEvent, undefined, { now: 1_700_000_000_000 })
    )

    expect(enriched.payload.model).toBe('gemini-3.5-pro')
    expect(enriched.payload.subagents).toHaveLength(2)
    expect(enriched.payload.subagents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: workingId,
          description: 'core-data',
          model: 'gemini-3.5-pro',
          state: 'working'
        }),
        expect.objectContaining({
          id: approvalId,
          description: 'needs-approval',
          model: 'gemini-3.5-pro',
          state: 'waiting'
        })
      ])
    )
    // Sleeping, killed, and monitor workers are excluded.
    expect(enriched.payload.subagents?.map((s) => s.id)).not.toContain(waitingId)
    expect(enriched.payload.subagents?.map((s) => s.id)).not.toContain(killedId)
    expect(enriched.payload.subagents?.map((s) => s.id)).not.toContain(monitorId)

    // A terminal done event enriches coordinator model without resurrecting active workers.
    const doneEnriched = withPrefetchedAntigravitySwarmSnapshot(snapshot, () =>
      enrichAntigravitySwarmHookEvent(
        {
          ...baseEvent,
          payload: { state: 'done', prompt: '/swarm build', agentType: 'antigravity' }
        },
        undefined,
        { now: 1_700_000_000_000 }
      )
    )
    expect(doneEnriched.payload.model).toBe('gemini-3.5-pro')
    expect(doneEnriched.payload.subagents).toBeUndefined()

    // Reject snapshots belonging to a different root conversation (e.g. pane switch A -> B).
    const otherConvEvent: AgentHookEventPayload = {
      ...baseEvent,
      providerSession: { key: 'conversation_id', id: '99999999-9999-9999-9999-999999999999' },
      payload: { state: 'working', prompt: 'unrelated', agentType: 'antigravity' }
    }
    const crossConvResult = withPrefetchedAntigravitySwarmSnapshot(snapshot, () =>
      enrichAntigravitySwarmHookEvent(otherConvEvent, undefined, { now: 1_700_000_000_000 })
    )
    expect(crossConvResult).toBe(otherConvEvent)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('bounds stalled Swarm hook prefetch and caps concurrent in-flight reads until readers settle', async () => {
  const state = createHookListenerState()
  let readCalls = 0
  let releaseReader!: () => void
  const uninterruptibleRead = async () => {
    readCalls += 1
    await new Promise<void>((resolve) => {
      releaseReader = resolve
    })
    return null
  }

  const body = {
    paneKey: 'pane-stall-1',
    payload: {
      conversationId: '11111111-1111-1111-1111-111111111111',
      hookEventName: 'PreToolUse'
    }
  }

  // First hook times out, but the underlying reader still holds the in-flight slot.
  const first = await prefetchAntigravitySwarmForHook(state, body, {
    maxWaitMs: 25,
    maxInFlight: 1,
    readSnapshot: uninterruptibleRead
  })
  expect(first).toBeNull()
  expect(readCalls).toBe(1)

  // Second hook skips optional enrichment instead of piling up another read while slot is full.
  const second = await prefetchAntigravitySwarmForHook(state, body, {
    maxWaitMs: 25,
    maxInFlight: 1,
    readSnapshot: uninterruptibleRead
  })
  expect(second).toBeNull()
  expect(readCalls).toBe(1)

  // Once the underlying reader settles, the slot is released so both live and spool readers run again.
  releaseReader()
  await new Promise((r) => setTimeout(r, 10))

  let resumedCalls = 0
  const prefetcher = new ServerHookTranscriptPrefetch({
    swarm: {
      maxWaitMs: 25,
      maxInFlight: 1,
      readSnapshot: async () => {
        resumedCalls += 1
        return null
      }
    }
  })
  const liveScope = await prefetcher.prefetchLive(state, 'antigravity', body)
  expect(liveScope).toBeDefined()
  expect(resumedCalls).toBe(1)
  liveScope?.release()

  const spoolScope = await prefetcher.prefetchSpool(state, 'antigravity', body)
  expect(spoolScope).toBeDefined()
  expect(resumedCalls).toBe(2)
  spoolScope?.release()
})
