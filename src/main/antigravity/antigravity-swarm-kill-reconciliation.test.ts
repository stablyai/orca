import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp/acp-dialects/antigravity-dialect'
import { AcpTimelineTranslator } from '../acp/timeline/acp-timeline-translator'
import { createAntigravityChildSessionObserver } from './antigravity-child-session-observer'

const tempDirs: string[] = []

function makeTempBrain(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-agy-swarm-kill-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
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
})
