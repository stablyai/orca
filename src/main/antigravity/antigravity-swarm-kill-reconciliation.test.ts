import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp/acp-dialects/antigravity-dialect'
import { AcpTimelineTranslator } from '../acp/timeline/acp-timeline-translator'
import { readAntigravitySubagentKilled } from './antigravity-swarm-kill-reconciliation'
import { createAntigravityChildSessionObserver } from './antigravity-child-session-observer'

const tempDirs: string[] = []
const lockedFiles: string[] = []

function makeTempBrain(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-agy-swarm-kill-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  vi.useRealTimers()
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

function monitorMembers(rootId: string, monitorId: string, wakeMode: string): string {
  return JSON.stringify({
    title: 'Monitor swarm',
    members: {
      coordinator: { conversation_id: rootId, role: 'coordinator', phase: 'RUNNING' },
      monitor: {
        conversation_id: monitorId,
        role: 'worker',
        phase: 'RUNNING',
        desired_state: 'RUNNING',
        wake_mode: wakeMode,
        killed: false,
        model: 'gemini-flash-worker-agy'
      }
    }
  })
}

function killedSubagentRecord(monitorId: string): string {
  return JSON.stringify({
    conversationId: monitorId,
    subagentDescriptor: { typeName: 'swarm', role: 'monitor' },
    state: 'SUBAGENT_STATE_KILLED'
  })
}

function openObserver(brainDir: string, rootId: string) {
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
  return { translator, evidence, observer: observer! }
}

describe('Swarm member readmission', () => {
  it('starts a new run when a cancelled member returns parked', async () => {
    const brainDir = makeTempBrain()
    const rootId = '7b1c2d3e-4f50-4a61-8b72-93a4b5c6d7e8'
    const monitorId = '0a1b2c3d-4e5f-4a60-8b71-92a3b4c5d6e7'
    const generated = join(brainDir, rootId, '.system_generated')
    const membersPath = join(generated, 'swarm', 'members.json')
    mkdirSync(join(generated, 'swarm'), { recursive: true })
    mkdirSync(join(generated, 'subagents'), { recursive: true })
    writeFileSync(
      join(generated, 'subagents', `${monitorId}.json`),
      JSON.stringify({
        conversationId: monitorId,
        subagentDescriptor: { typeName: 'swarm', role: 'monitor' },
        state: 'SUBAGENT_STATE_RUNNING'
      })
    )
    writeFileSync(membersPath, monitorMembers(rootId, monitorId, 'working'))

    const { evidence, observer } = openObserver(brainDir, rootId)
    try {
      await observer.flushForTest!()
      writeFileSync(membersPath, `${monitorMembers(rootId, monitorId, 'working')}\n`)
      await observer.flushForTest!()
      writeFileSync(membersPath, '{"members":{}}')
      await observer.flushForTest!()
      writeFileSync(membersPath, monitorMembers(rootId, monitorId, 'mentions'))
      await observer.flushForTest!()

      const runs = evidence.map((ev) =>
        ev.type === 'live'
          ? [ev.child.state, ev.child.handle.runId, ev.restart === true]
          : ev.type === 'ended'
            ? [ev.outcome, ev.handle.runId]
            : [ev.type]
      )
      const initialRun = runs[0]?.[1]
      const readmitted = runs.at(-1)?.[1]
      expect(initialRun).toMatch(/^acp-child-run:/)
      expect(readmitted).toMatch(/^acp-child-run:/)
      expect(readmitted).not.toBe(initialRun)
      expect(runs).toEqual([
        ['working', initialRun, true],
        ['cancelled', initialRun],
        ['idle', readmitted, true]
      ])
    } finally {
      observer.dispose()
    }
  })
})

describe('Swarm members killed outside members.json', () => {
  it('reads a killed subagent record as stopped while members.json still says running', async () => {
    const brainDir = makeTempBrain()
    const rootId = '7b1c2d3e-4f50-4a61-8b72-93a4b5c6d7e8'
    const monitorId = '0a1b2c3d-4e5f-4a60-8b71-92a3b4c5d6e7'
    const swarmDir = join(brainDir, rootId, '.system_generated', 'swarm')
    const subMetaDir = join(brainDir, rootId, '.system_generated', 'subagents')
    mkdirSync(swarmDir, { recursive: true })
    mkdirSync(subMetaDir, { recursive: true })
    mkdirSync(join(brainDir, monitorId, '.system_generated', 'logs'), { recursive: true })
    writeFileSync(join(swarmDir, 'members.json'), monitorMembers(rootId, monitorId, 'working'))
    writeFileSync(join(subMetaDir, `${monitorId}.json`), killedSubagentRecord(monitorId))

    const { translator, evidence, observer } = openObserver(brainDir, rootId)
    await observer.flushForTest!()

    // A member that was already stopped is not surfaced as a new live child.
    expect(translator.subagents.has(monitorId)).toBe(false)
    expect(evidence.some((ev) => ev.type === 'live' && ev.child.handle.id === monitorId)).toBe(
      false
    )
    observer.dispose()
  })

  it('stops a tracked Swarm child when only its subagent record turns killed', async () => {
    const brainDir = makeTempBrain()
    const rootId = '9d3e4f50-6b72-4c83-8d94-b5c6d7e8f901'
    const monitorId = '2c3d4e5f-6a71-4b82-9c93-a4b5c6d7e8f9'
    const swarmDir = join(brainDir, rootId, '.system_generated', 'swarm')
    const subMetaDir = join(brainDir, rootId, '.system_generated', 'subagents')
    mkdirSync(swarmDir, { recursive: true })
    mkdirSync(subMetaDir, { recursive: true })
    mkdirSync(join(brainDir, monitorId, '.system_generated', 'logs'), { recursive: true })
    writeFileSync(join(swarmDir, 'members.json'), monitorMembers(rootId, monitorId, 'working'))

    const { evidence, observer } = openObserver(brainDir, rootId)
    await observer.flushForTest!()
    expect(
      evidence.some(
        (ev) =>
          ev.type === 'live' && ev.child.handle.id === monitorId && ev.child.state === 'working'
      )
    ).toBe(true)

    // manage_subagents kill updates only the subagent record; members.json stays as it was.
    writeFileSync(join(subMetaDir, `${monitorId}.json`), killedSubagentRecord(monitorId))
    await observer.flushForTest!()
    expect(
      evidence.some(
        (ev) => ev.type === 'ended' && ev.handle.id === monitorId && ev.outcome === 'cancelled'
      )
    ).toBe(true)
    observer.dispose()
  })

  it('stops a tracked Swarm member on parent kill_all and keeps it stopped after members.json changes', async () => {
    const brainDir = makeTempBrain()
    const rootId = '8c2d3e4f-5a61-4b72-9c83-a4b5c6d7e8f9'
    const monitorId = '1b2c3d4e-5f60-4a71-8b82-93a4b5c6d7e8'
    const swarmDir = join(brainDir, rootId, '.system_generated', 'swarm')
    const subMetaDir = join(brainDir, rootId, '.system_generated', 'subagents')
    const parentLogDir = join(brainDir, rootId, '.system_generated', 'logs')
    mkdirSync(swarmDir, { recursive: true })
    mkdirSync(subMetaDir, { recursive: true })
    mkdirSync(parentLogDir, { recursive: true })
    mkdirSync(join(brainDir, monitorId, '.system_generated', 'logs'), { recursive: true })
    writeFileSync(join(swarmDir, 'members.json'), monitorMembers(rootId, monitorId, 'working'))
    const parentTranscript = join(parentLogDir, 'transcript.jsonl')
    writeFileSync(parentTranscript, '')

    const { evidence, observer } = openObserver(brainDir, rootId)
    await observer.flushForTest!()
    expect(
      evidence.some(
        (ev) =>
          ev.type === 'live' && ev.child.handle.id === monitorId && ev.child.state === 'working'
      )
    ).toBe(true)

    appendFileSync(
      parentTranscript,
      `${JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        tool_calls: [{ name: 'manage_subagents', args: { Action: '"kill_all"' } }]
      })}\n`
    )
    await observer.flushForTest!()
    const endedIndex = evidence.findIndex(
      (ev) => ev.type === 'ended' && ev.handle.id === monitorId && ev.outcome === 'cancelled'
    )
    expect(endedIndex).toBeGreaterThanOrEqual(0)

    // Antigravity marks the subagent record killed but leaves members.json at RUNNING.
    writeFileSync(join(subMetaDir, `${monitorId}.json`), killedSubagentRecord(monitorId))
    writeFileSync(join(swarmDir, 'members.json'), monitorMembers(rootId, monitorId, 'mentions'))
    await observer.flushForTest!()
    expect(
      evidence
        .slice(endedIndex + 1)
        .some((ev) => ev.type === 'live' && ev.child.handle.id === monitorId)
    ).toBe(false)
    observer.dispose()
  })

  it('stops a tracked Swarm member whose kill marker lands without a members.json change', async () => {
    const brainDir = makeTempBrain()
    const rootId = '9d3e4f50-6b72-4c83-8d94-b5c6d7e8f9a0'
    const monitorId = '2c3d4e5f-6071-4b82-9c93-a4b5c6d7e8f9'
    const swarmDir = join(brainDir, rootId, '.system_generated', 'swarm')
    const subMetaDir = join(brainDir, rootId, '.system_generated', 'subagents')
    mkdirSync(swarmDir, { recursive: true })
    mkdirSync(subMetaDir, { recursive: true })
    mkdirSync(join(brainDir, monitorId, '.system_generated', 'logs'), { recursive: true })
    writeFileSync(join(swarmDir, 'members.json'), monitorMembers(rootId, monitorId, 'anything'))

    const { evidence, observer } = openObserver(brainDir, rootId)
    await observer.flushForTest!()
    expect(
      evidence.some(
        (ev) => ev.type === 'live' && ev.child.handle.id === monitorId && ev.child.state === 'idle'
      )
    ).toBe(true)

    // Antigravity's kill_all writes only the subagent record; members.json keeps its mtime.
    writeFileSync(join(subMetaDir, `${monitorId}.json`), killedSubagentRecord(monitorId))
    await observer.flushForTest!()
    expect(
      evidence.some(
        (ev) => ev.type === 'ended' && ev.handle.id === monitorId && ev.outcome === 'cancelled'
      )
    ).toBe(true)
    observer.dispose()
  })

  it('stops only the targeted Swarm member on parent kill by id and caches unchanged kill records by stat', async () => {
    const brainDir = makeTempBrain()
    const rootId = '1e2f3a4b-5c6d-4e7f-8a9b-0c1d2e3f4a5b'
    const monitorId = '3a4b5c6d-7e8f-4a9b-8c0d-1e2f3a4b5c6d'
    const workerId = '4b5c6d7e-8f9a-4b0c-9d1e-2f3a4b5c6d7e'
    const swarmDir = join(brainDir, rootId, '.system_generated', 'swarm')
    const subMetaDir = join(brainDir, rootId, '.system_generated', 'subagents')
    const parentLogDir = join(brainDir, rootId, '.system_generated', 'logs')
    mkdirSync(swarmDir, { recursive: true })
    mkdirSync(subMetaDir, { recursive: true })
    mkdirSync(parentLogDir, { recursive: true })
    mkdirSync(join(brainDir, monitorId, '.system_generated', 'logs'), { recursive: true })
    mkdirSync(join(brainDir, workerId, '.system_generated', 'logs'), { recursive: true })

    writeFileSync(
      join(swarmDir, 'members.json'),
      JSON.stringify({
        title: 'Monitor swarm',
        members: {
          coordinator: { conversation_id: rootId, role: 'coordinator', phase: 'RUNNING' },
          monitor: {
            conversation_id: monitorId,
            role: 'worker',
            phase: 'RUNNING',
            wake_mode: 'anything',
            killed: false
          },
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
      join(subMetaDir, `${monitorId}.json`),
      JSON.stringify({
        conversationId: monitorId,
        subagentDescriptor: { typeName: 'swarm', role: 'monitor' },
        state: 'SUBAGENT_STATE_ALIVE'
      })
    )
    const parentTranscript = join(parentLogDir, 'transcript.jsonl')
    writeFileSync(parentTranscript, '')

    const first = await readAntigravitySubagentKilled(brainDir, rootId, monitorId)
    expect(first.killed).toBe(false)
    expect(first.stat).toBeDefined()
    const cached = await readAntigravitySubagentKilled(brainDir, rootId, monitorId, first.stat)
    expect(cached.killed).toBe(false)
    expect(cached.stat).toBe(first.stat)

    const { evidence, observer } = openObserver(brainDir, rootId)
    await observer.flushForTest!()

    appendFileSync(
      parentTranscript,
      `${JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        tool_calls: [
          {
            name: 'manage_subagents',
            args: { Action: '"kill"', ConversationIds: JSON.stringify([monitorId]) }
          }
        ]
      })}\n`
    )
    await observer.flushForTest!()
    expect(
      evidence.some(
        (ev) => ev.type === 'ended' && ev.handle.id === monitorId && ev.outcome === 'cancelled'
      )
    ).toBe(true)
    expect(evidence.some((ev) => ev.type === 'ended' && ev.handle.id === workerId)).toBe(false)

    writeFileSync(join(subMetaDir, `${monitorId}.json`), killedSubagentRecord(monitorId))
    const afterKill = await readAntigravitySubagentKilled(brainDir, rootId, monitorId, first.stat)
    expect(afterKill.killed).toBe(true)
    expect(afterKill.stat).not.toBe(first.stat)
    observer.dispose()
  })

  it('fences an older parent kill_all against a replacement Swarm member admitted in the same tick', async () => {
    const brainDir = makeTempBrain()
    const rootId = '2f3a4b5c-6d7e-4f8a-9b0c-1d2e3f4a5b6c'
    const oldWorkerId = '5c6d7e8f-9a0b-4c1d-8e2f-3a4b5c6d7e8f'
    const freshWorkerId = '6d7e8f9a-0b1c-4d2e-9f3a-4b5c6d7e8f9a'
    const swarmDir = join(brainDir, rootId, '.system_generated', 'swarm')
    const subMetaDir = join(brainDir, rootId, '.system_generated', 'subagents')
    const parentLogDir = join(brainDir, rootId, '.system_generated', 'logs')
    mkdirSync(swarmDir, { recursive: true })
    mkdirSync(subMetaDir, { recursive: true })
    mkdirSync(parentLogDir, { recursive: true })
    mkdirSync(join(brainDir, oldWorkerId, '.system_generated', 'logs'), { recursive: true })
    mkdirSync(join(brainDir, freshWorkerId, '.system_generated', 'logs'), { recursive: true })

    writeFileSync(join(swarmDir, 'members.json'), monitorMembers(rootId, oldWorkerId, 'anything'))
    const parentTranscript = join(parentLogDir, 'transcript.jsonl')
    writeFileSync(parentTranscript, '')

    const { evidence, observer } = openObserver(brainDir, rootId)
    await observer.flushForTest!()

    // Between polls, parent runs kill_all and then spawns a replacement Swarm worker.
    appendFileSync(
      parentTranscript,
      `${JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        tool_calls: [{ name: 'manage_subagents', args: { Action: '"kill_all"' } }]
      })}\n`
    )
    writeFileSync(join(subMetaDir, `${oldWorkerId}.json`), killedSubagentRecord(oldWorkerId))
    writeFileSync(
      join(subMetaDir, `${freshWorkerId}.json`),
      JSON.stringify({
        conversationId: freshWorkerId,
        subagentDescriptor: { typeName: 'swarm', role: 'monitor' },
        state: 'SUBAGENT_STATE_ALIVE'
      })
    )
    writeFileSync(
      join(swarmDir, 'members.json'),
      JSON.stringify({
        title: 'Monitor swarm',
        members: {
          coordinator: { conversation_id: rootId, role: 'coordinator', phase: 'RUNNING' },
          old: {
            conversation_id: oldWorkerId,
            role: 'worker',
            phase: 'RUNNING',
            wake_mode: 'anything',
            killed: false
          },
          fresh: {
            conversation_id: freshWorkerId,
            role: 'worker',
            phase: 'RUNNING',
            wake_mode: 'anything',
            killed: false
          }
        }
      })
    )

    await observer.flushForTest!()
    expect(
      evidence.some(
        (ev) => ev.type === 'ended' && ev.handle.id === oldWorkerId && ev.outcome === 'cancelled'
      )
    ).toBe(true)
    expect(
      evidence.some(
        (ev) =>
          ev.type === 'live' && ev.child.handle.id === freshWorkerId && ev.child.state === 'idle'
      )
    ).toBe(true)
    expect(evidence.some((ev) => ev.type === 'ended' && ev.handle.id === freshWorkerId)).toBe(false)
    observer.dispose()
  })

  it('caches unchanged malformed subagent metadata and recovers when rewritten as killed', async () => {
    const brainDir = makeTempBrain()
    const rootId = '3a4b5c6d-7e8f-4a9b-8c0d-1e2f3a4b5c6d'
    const monitorId = '7e8f9a0b-1c2d-4e3f-8a4b-5c6d7e8f9a0b'
    const subMetaDir = join(brainDir, rootId, '.system_generated', 'subagents')
    mkdirSync(subMetaDir, { recursive: true })
    const metaFile = join(subMetaDir, `${monitorId}.json`)

    writeFileSync(metaFile, '{')
    const invalid1 = await readAntigravitySubagentKilled(brainDir, rootId, monitorId)
    expect(invalid1.killed).toBe(false)
    expect(invalid1.stat).toBeDefined()

    const invalid2 = await readAntigravitySubagentKilled(brainDir, rootId, monitorId, invalid1.stat)
    expect(invalid2.killed).toBe(false)
    expect(invalid2.stat).toBe(invalid1.stat)

    writeFileSync(metaFile, killedSubagentRecord(monitorId))
    const recovered = await readAntigravitySubagentKilled(
      brainDir,
      rootId,
      monitorId,
      invalid1.stat
    )
    expect(recovered.killed).toBe(true)
    expect(recovered.stat).not.toBe(invalid1.stat)
  })

  it('detects a kill marker via directory watch without waiting for an idle poll tick', async () => {
    const brainDir = makeTempBrain()
    const rootId = '4b5c6d7e-8f9a-4b0c-9d1e-2f3a4b5c6d7e'
    const monitorId = '8f9a0b1c-2d3e-4f4a-8b5c-6d7e8f9a0b1c'
    const swarmDir = join(brainDir, rootId, '.system_generated', 'swarm')
    const subMetaDir = join(brainDir, rootId, '.system_generated', 'subagents')
    mkdirSync(swarmDir, { recursive: true })
    mkdirSync(subMetaDir, { recursive: true })
    mkdirSync(join(brainDir, monitorId, '.system_generated', 'logs'), { recursive: true })
    writeFileSync(join(swarmDir, 'members.json'), monitorMembers(rootId, monitorId, 'anything'))
    writeFileSync(
      join(subMetaDir, `${monitorId}.json`),
      JSON.stringify({
        conversationId: monitorId,
        subagentDescriptor: { typeName: 'swarm', role: 'monitor' },
        state: 'SUBAGENT_STATE_ALIVE'
      })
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
        now: () => 60_000
      },
      { brainDir, activePollMs: 60_000, idleSwarmPollMs: 60_000 }
    )!

    try {
      await observer.readyForTest
      await vi.waitFor(() => {
        expect(
          evidence.some(
            (ev) =>
              ev.type === 'live' && ev.child.handle.id === monitorId && ev.child.state === 'idle'
          )
        ).toBe(true)
      })

      writeFileSync(join(subMetaDir, `${monitorId}.json`), killedSubagentRecord(monitorId))
      await vi.waitFor(() => {
        expect(
          evidence.some(
            (ev) => ev.type === 'ended' && ev.handle.id === monitorId && ev.outcome === 'cancelled'
          )
        ).toBe(true)
      })
    } finally {
      observer.dispose()
    }
  })

  it('keeps an admission stop-all fence across chunked >2 MiB parent transcript reads', async () => {
    const brainDir = makeTempBrain()
    const rootId = '5c6d7e8f-9a0b-4c1d-8e2f-3a4b5c6d7e8f'
    const oldWorkerId = '6d7e8f9a-0b1c-4d2e-9f3a-4b5c6d7e8f9a'
    const freshWorkerId = '7e8f9a0b-1c2d-4e3f-8a4b-5c6d7e8f9a0b'
    const swarmDir = join(brainDir, rootId, '.system_generated', 'swarm')
    const subMetaDir = join(brainDir, rootId, '.system_generated', 'subagents')
    const parentLogDir = join(brainDir, rootId, '.system_generated', 'logs')
    mkdirSync(swarmDir, { recursive: true })
    mkdirSync(subMetaDir, { recursive: true })
    mkdirSync(parentLogDir, { recursive: true })
    mkdirSync(join(brainDir, oldWorkerId, '.system_generated', 'logs'), { recursive: true })
    mkdirSync(join(brainDir, freshWorkerId, '.system_generated', 'logs'), { recursive: true })

    writeFileSync(join(swarmDir, 'members.json'), monitorMembers(rootId, oldWorkerId, 'anything'))
    const parentTranscript = join(parentLogDir, 'transcript.jsonl')
    writeFileSync(parentTranscript, '')

    const { evidence, observer } = openObserver(brainDir, rootId)
    await observer.flushForTest!()

    // Write >2 MiB of parent transcript followed by an older kill_all, then admit a replacement worker.
    const fillerLine = `${JSON.stringify({ step_index: 1, type: 'GENERIC', content: 'x'.repeat(16 * 1024) })}\n`
    appendFileSync(parentTranscript, fillerLine.repeat(135))
    appendFileSync(
      parentTranscript,
      `${JSON.stringify({
        step_index: 200,
        type: 'PLANNER_RESPONSE',
        tool_calls: [{ name: 'manage_subagents', args: { Action: '"kill_all"' } }]
      })}\n`
    )
    writeFileSync(join(subMetaDir, `${oldWorkerId}.json`), killedSubagentRecord(oldWorkerId))
    writeFileSync(
      join(subMetaDir, `${freshWorkerId}.json`),
      JSON.stringify({
        conversationId: freshWorkerId,
        subagentDescriptor: { typeName: 'swarm', role: 'monitor' },
        state: 'SUBAGENT_STATE_ALIVE'
      })
    )
    writeFileSync(
      join(swarmDir, 'members.json'),
      JSON.stringify({
        title: 'Monitor swarm',
        members: {
          coordinator: { conversation_id: rootId, role: 'coordinator', phase: 'RUNNING' },
          old: {
            conversation_id: oldWorkerId,
            role: 'worker',
            phase: 'RUNNING',
            wake_mode: 'anything',
            killed: false
          },
          fresh: {
            conversation_id: freshWorkerId,
            role: 'worker',
            phase: 'RUNNING',
            wake_mode: 'anything',
            killed: false
          }
        }
      })
    )

    // Tick 1 reads the first 2 MiB chunk; then unrelated output arrives past the watermark before tick 2 reaches the older kill_all.
    await observer.flushForTest!()
    appendFileSync(
      parentTranscript,
      `${JSON.stringify({ step_index: 201, type: 'GENERIC', content: 'unrelated output after admission' })}\n`
    )
    await observer.flushForTest!()
    expect(
      evidence.some(
        (ev) => ev.type === 'ended' && ev.handle.id === oldWorkerId && ev.outcome === 'cancelled'
      )
    ).toBe(true)
    expect(evidence.some((ev) => ev.type === 'ended' && ev.handle.id === freshWorkerId)).toBe(false)

    // A genuinely newer kill_all appended after the watermark still stops the replacement worker.
    appendFileSync(
      parentTranscript,
      `${JSON.stringify({
        step_index: 202,
        type: 'PLANNER_RESPONSE',
        tool_calls: [{ name: 'manage_subagents', args: { Action: '"kill_all"' } }]
      })}\n`
    )
    await observer.flushForTest!()
    expect(
      evidence.some(
        (ev) => ev.type === 'ended' && ev.handle.id === freshWorkerId && ev.outcome === 'cancelled'
      )
    ).toBe(true)
    observer.dispose()
  })

  it.skipIf(process.platform === 'win32')(
    'retries a transiently unreadable kill marker once permissions recover',
    async () => {
      const brainDir = makeTempBrain()
      const rootId = '6d7e8f9a-0b1c-4d2e-9f3a-4b5c6d7e8f9a'
      const monitorId = '9a0b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d'
      const swarmDir = join(brainDir, rootId, '.system_generated', 'swarm')
      const subMetaDir = join(brainDir, rootId, '.system_generated', 'subagents')
      mkdirSync(swarmDir, { recursive: true })
      mkdirSync(subMetaDir, { recursive: true })
      mkdirSync(join(brainDir, monitorId, '.system_generated', 'logs'), { recursive: true })
      const metaFile = join(subMetaDir, `${monitorId}.json`)
      writeFileSync(join(swarmDir, 'members.json'), monitorMembers(rootId, monitorId, 'anything'))
      writeFileSync(
        metaFile,
        JSON.stringify({
          conversationId: monitorId,
          subagentDescriptor: { typeName: 'swarm', role: 'monitor' },
          state: 'SUBAGENT_STATE_ALIVE'
        })
      )

      const { evidence, observer } = openObserver(brainDir, rootId)
      await observer.flushForTest!()

      writeFileSync(metaFile, killedSubagentRecord(monitorId))
      chmodSync(metaFile, 0o000)
      lockedFiles.push(metaFile)
      await observer.flushForTest!()
      expect(evidence.some((ev) => ev.type === 'ended' && ev.handle.id === monitorId)).toBe(false)

      chmodSync(metaFile, 0o600)
      await observer.flushForTest!()
      expect(
        evidence.some(
          (ev) => ev.type === 'ended' && ev.handle.id === monitorId && ev.outcome === 'cancelled'
        )
      ).toBe(true)
      observer.dispose()
    }
  )

  it('reconciles whole-file swarm roster loss and stops 1s polling without falsely ending on torn JSON', async () => {
    vi.useFakeTimers()
    const brainDir = makeTempBrain()
    const rootId = '11111111-aaaa-4fff-8bbb-000000000008'
    const workerA = '22222222-aaaa-4fff-8bbb-000000000008'
    const swarmDir = join(brainDir, rootId, '.system_generated', 'swarm')
    const membersPath = join(swarmDir, 'members.json')
    const logA = join(brainDir, workerA, '.system_generated', 'logs', 'transcript.jsonl')
    mkdirSync(swarmDir, { recursive: true })
    mkdirSync(join(brainDir, workerA, '.system_generated', 'logs'), { recursive: true })
    writeFileSync(
      logA,
      `${JSON.stringify({ step_index: 0, type: 'PLANNER_RESPONSE', content: 'A working' })}\n`
    )
    writeFileSync(membersPath, monitorMembers(rootId, workerA, 'working'))

    const translator = new AcpTimelineTranslator({
      sessionId: rootId,
      dialect: ANTIGRAVITY_ACP_DIALECT,
      agentName: 'Antigravity'
    })
    translator.openPrompt('turn-1', 1_000)
    const events: ReturnType<AcpTimelineTranslator['notification']> = []
    const evidence: ReturnType<AcpTimelineTranslator['subagents']['drainEvidence']> = []
    let clock = 1_000
    const observer = createAntigravityChildSessionObserver(
      {
        launch: { args: ['acp'], env: {} },
        providerSessionId: rootId,
        emit: (method, params) => {
          events.push(...translator.notification(method, params, clock))
          evidence.push(...translator.subagents.drainEvidence())
        },
        now: () => clock
      },
      { brainDir, activePollMs: 1_000, idleSwarmPollMs: 3_000 }
    )

    try {
      await observer!.readyForTest
      await vi.waitFor(() => {
        expect(translator.subagents.has(workerA)).toBe(true)
        expect(vi.getTimerCount()).toBe(1)
      })

      // Move past PENDING_SPAWN_WINDOW_MS so only active child work keeps the 1s timer armed.
      clock = 30_000

      // A torn/corrupt members.json write must NOT stop the live working worker.
      writeFileSync(membersPath, '{')
      await vi.advanceTimersByTimeAsync(1_000)
      await vi.waitFor(() => {
        expect(vi.getTimerCount()).toBe(1)
      })
      expect(evidence.some((ev) => ev.type === 'ended' && ev.handle.id === workerA)).toBe(false)

      // Whole-file roster loss (members.json removed) must drain final transcript, stop worker, and stop polling.
      appendFileSync(
        logA,
        `${JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', content: 'A final before loss' })}\n`
      )
      rmSync(membersPath, { force: true })
      await vi.advanceTimersByTimeAsync(1_000)
      await vi.waitFor(() => {
        expect(
          evidence.some(
            (ev) => ev.type === 'ended' && ev.handle.id === workerA && ev.outcome === 'cancelled'
          )
        ).toBe(true)
        expect(vi.getTimerCount()).toBe(0)
      })
      expect(
        events.some(
          (ev) =>
            ev.type === 'text.delta' &&
            ev.producer?.agentId === workerA &&
            ev.text.includes('A final before loss')
        )
      ).toBe(true)
    } finally {
      observer!.dispose()
    }
  })
})
