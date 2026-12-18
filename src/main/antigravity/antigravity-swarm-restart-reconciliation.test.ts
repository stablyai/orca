import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAgentChildWorkAdmission } from '../../shared/agent-status/child-work/agent-status-child-work-admission'
import { reconcileAgentChildWorkEvidence } from '../../shared/agent-status/child-work/agent-status-child-work-reconciliation'
import { makeStructuredAgentStatusSubject } from '../../shared/agent-status/contracts/agent-status-subject'
import { createAgentStatusStore } from '../../shared/agent-status/store/agent-status-store'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp/acp-dialects/antigravity-dialect'
import { AcpTimelineTranslator } from '../acp/timeline/acp-timeline-translator'
import { antigravityTranscriptPath } from './antigravity-brain-paths'
import { createAntigravityChildSessionObserver } from './antigravity-child-session-observer'
import * as subagentMetadata from './antigravity-subagent-metadata'

const tempDirs: string[] = []
const lockedFiles: string[] = []

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  for (const file of lockedFiles.splice(0)) {
    try {
      chmodSync(file, 0o600)
    } catch {
      // Best-effort cleanup for locked test files.
    }
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

const subagentRecord = (id: string, state: string): string =>
  JSON.stringify({
    conversationId: id,
    subagentDescriptor: { typeName: 'swarm', role: 'worker' },
    state
  })

const RESTART_NOTICE_LINE = `${JSON.stringify({
  step_index: 1,
  type: 'SYSTEM_MESSAGE',
  content:
    '[Notice] All your subagents and background tasks have been stopped due to server restart'
})}\n`

function setupSwarmFixture(
  prefix: string,
  rootId: string,
  workers: Record<string, { id: string; wakeMode: 'working' | 'mentions' }>
) {
  const brainDir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(brainDir)
  const swarmDir = join(brainDir, rootId, '.system_generated', 'swarm')
  const subMetaDir = join(brainDir, rootId, '.system_generated', 'subagents')
  const parentLogDir = join(brainDir, rootId, '.system_generated', 'logs')
  const membersPath = join(swarmDir, 'members.json')
  const parentTranscript = join(parentLogDir, 'transcript.jsonl')
  mkdirSync(swarmDir, { recursive: true })
  mkdirSync(subMetaDir, { recursive: true })
  mkdirSync(parentLogDir, { recursive: true })
  writeFileSync(parentTranscript, '')

  const logs: Record<string, string> = {}
  const members: Record<string, Record<string, unknown>> = {
    coordinator: { conversation_id: rootId, role: 'coordinator', phase: 'RUNNING' }
  }
  for (const [name, worker] of Object.entries(workers)) {
    mkdirSync(join(brainDir, worker.id, '.system_generated', 'logs'), { recursive: true })
    const logPath = antigravityTranscriptPath(brainDir, worker.id)
    writeFileSync(logPath, '')
    logs[name] = logPath
    members[name] = {
      conversation_id: worker.id,
      role: 'worker',
      phase: 'RUNNING',
      wake_mode: worker.wakeMode,
      killed: false
    }
  }
  const membersJson = JSON.stringify({ title: prefix, members })
  writeFileSync(membersPath, membersJson)
  return { brainDir, subMetaDir, membersPath, membersJson, parentTranscript, logs }
}

describe('Antigravity Swarm restart/resume reconciliation (#62067)', () => {
  it('reopens settled pre-restart Swarm workers (working and idle) with started: true without replaying prior lines', async () => {
    const rootId = 'f9c5f996-20ab-420b-a8a6-33381fd4d166'
    const workingWorkerId = '11111111-2222-4333-8444-555555555555'
    const idleWorkerId = '66666666-7777-4888-8999-aaaaaaaaaaaa'
    const fx = setupSwarmFixture('orca-agy-restart-', rootId, {
      builder: { id: workingWorkerId, wakeMode: 'working' },
      watcher: { id: idleWorkerId, wakeMode: 'mentions' }
    })
    writeFileSync(
      join(fx.subMetaDir, `${workingWorkerId}.json`),
      subagentRecord(workingWorkerId, 'SUBAGENT_STATE_RUNNING')
    )
    writeFileSync(
      fx.logs.builder,
      `${JSON.stringify({ step_index: 0, type: 'PLANNER_RESPONSE', content: 'PRE-RESTART LINE' })}\n`
    )

    const parent = makeStructuredAgentStatusSubject(
      { executionHostId: 'local', wslDistro: null, workspaceId: '/repo', workspaceKind: 'folder' },
      'orca-session-restart'
    )
    const store = createAgentStatusStore({ epoch: 'restart-reconcile', mode: 'authority' })
    store.applyMutation({ parent: { subject: parent } })
    let nextChildId = 0
    const admission = createAgentChildWorkAdmission(store, {
      mintChildWorkId: () => `child-${++nextChildId}`
    })
    const reconcile = (items: Parameters<typeof reconcileAgentChildWorkEvidence>[0]['evidence']) =>
      reconcileAgentChildWorkEvidence({
        store,
        admission,
        parent,
        evidence: items,
        provider: 'antigravity'
      })

    for (const [idx, [id, state, description]] of [
      [workingWorkerId, 'working', 'builder'],
      [idleWorkerId, 'idle', 'watcher']
    ].entries()) {
      const handle = { idKind: 'task_id' as const, id, runId: `acp-child-run:pre-${idx + 1}` }
      reconcile([
        {
          type: 'live',
          observedAt: 1_000,
          child: {
            handle,
            kind: 'agent',
            residency: 'background',
            state: state === 'working' ? 'working' : 'idle',
            description,
            stoppable: true
          },
          restart: true
        },
        { type: 'ended', observedAt: 1_500, handle, outcome: 'cancelled' }
      ])
    }
    expect(store.getChildren(parent).every((c) => c.membership === 'settled')).toBe(true)

    const translator = new AcpTimelineTranslator({
      sessionId: rootId,
      dialect: ANTIGRAVITY_ACP_DIALECT,
      agentName: 'Antigravity'
    })
    translator.openPrompt('turn-2', 2_000)
    const events: ReturnType<AcpTimelineTranslator['notification']> = []
    const evidence: ReturnType<AcpTimelineTranslator['subagents']['drainEvidence']> = []
    const observer = createAntigravityChildSessionObserver(
      {
        launch: { args: ['acp'], env: {} },
        providerSessionId: rootId,
        emit: (method, params) => {
          events.push(...translator.notification(method, params, 3_000))
          const drained = translator.subagents.drainEvidence()
          evidence.push(...drained)
          reconcile(drained)
        },
        now: () => 3_000
      },
      { brainDir: fx.brainDir }
    )!

    try {
      await observer.flushForTest!()
      for (const id of [workingWorkerId, idleWorkerId]) {
        const live = evidence.find((ev) => ev.type === 'live' && ev.child.handle.id === id)
        expect(live?.type === 'live' && live.restart).toBe(true)
        expect(live?.type === 'live' ? live.child.handle.runId : '').toMatch(/^acp-child-run:/)
      }
      const childrenAfter = store.getChildren(parent)
      expect(childrenAfter).toHaveLength(2)
      expect(childrenAfter.every((c) => c.membership === 'live')).toBe(true)
      expect(
        events.some((ev) => ev.type === 'text.delta' && ev.text.includes('PRE-RESTART LINE'))
      ).toBe(false)

      appendFileSync(
        fx.logs.builder,
        `${JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', content: 'POST-RESTART WORK' })}\n`
      )
      await observer.flushForTest!()
      expect(
        events.some(
          (ev) =>
            ev.type === 'text.delta' &&
            ev.producer?.agentId === workingWorkerId &&
            ev.text.includes('POST-RESTART WORK')
        )
      ).toBe(true)
    } finally {
      observer.dispose()
    }
  })

  it('keeps restart-stopped Swarm workers scheduled past the activation window and reopens live ones while keeping killed workers stopped', async () => {
    vi.useFakeTimers()
    const rootId = 'aa11bb22-cc33-4dd4-8ee5-ff6600112233'
    const liveWorkerId = '11aa22bb-33cc-4dd4-8ee5-ff6600112233'
    const transcriptWorkerId = '22bb33cc-44dd-4ee5-8ff6-001122334455'
    const killedWorkerId = '33cc44dd-55ee-4ff6-8001-112233445566'
    const fx = setupSwarmFixture('orca-agy-stop-all-', rootId, {
      live: { id: liveWorkerId, wakeMode: 'mentions' },
      stream: { id: transcriptWorkerId, wakeMode: 'mentions' },
      doomed: { id: killedWorkerId, wakeMode: 'mentions' }
    })

    let clock = 1_000
    const translator = new AcpTimelineTranslator({
      sessionId: rootId,
      dialect: ANTIGRAVITY_ACP_DIALECT,
      agentName: 'Antigravity'
    })
    translator.openPrompt('turn-1', clock)
    const events: ReturnType<AcpTimelineTranslator['notification']> = []
    const evidence: ReturnType<AcpTimelineTranslator['subagents']['drainEvidence']> = []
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
      { brainDir: fx.brainDir, activePollMs: 1_000, idleSwarmPollMs: 3_000 }
    )!

    try {
      observer.start?.()
      await observer.readyForTest
      await vi.waitFor(() => {
        expect(translator.subagents.openIds.sort()).toEqual(
          [liveWorkerId, transcriptWorkerId, killedWorkerId].sort()
        )
      })

      // Move past the 20s activation window so only the scheduler keeps polling alive.
      clock = 30_000
      writeFileSync(
        join(fx.subMetaDir, `${killedWorkerId}.json`),
        subagentRecord(killedWorkerId, 'SUBAGENT_STATE_KILLED')
      )
      writeFileSync(fx.membersPath, '{')
      appendFileSync(fx.parentTranscript, RESTART_NOTICE_LINE)
      await vi.advanceTimersByTimeAsync(1_000)
      await vi.waitFor(() => {
        expect(translator.subagents.openIds).toEqual([])
      })
      const afterRestartNotice = evidence.length
      expect(vi.getTimerCount()).toBe(1)

      // Later child transcript write reopens on scheduled idle polling without any parent update.
      appendFileSync(
        fx.logs.stream,
        `${JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', content: 'Stream worker resumed!' })}\n`
      )
      await vi.advanceTimersByTimeAsync(3_000)
      await vi.waitFor(() => {
        expect(
          evidence
            .slice(afterRestartNotice)
            .some(
              (ev) =>
                ev.type === 'live' &&
                ev.child.handle.id === transcriptWorkerId &&
                ev.restart === true
            )
        ).toBe(true)
      })
      expect(
        events.some(
          (ev) =>
            ev.type === 'text.delta' &&
            ev.producer?.agentId === transcriptWorkerId &&
            ev.text.includes('Stream worker resumed!')
        )
      ).toBe(true)

      writeFileSync(fx.membersPath, fx.membersJson)
      appendFileSync(
        fx.parentTranscript,
        `${JSON.stringify({
          step_index: 2,
          type: 'PLANNER_RESPONSE',
          tool_calls: [{ name: 'post_message', args: { text: '"@live status check"' } }]
        })}\n`
      )
      await vi.advanceTimersByTimeAsync(1_000)
      await vi.waitFor(() => {
        expect(
          evidence
            .slice(afterRestartNotice)
            .some(
              (ev) =>
                ev.type === 'live' &&
                ev.child.handle.id === liveWorkerId &&
                ev.child.state === 'idle' &&
                ev.restart === true
            )
        ).toBe(true)
      })
      expect(
        evidence
          .slice(afterRestartNotice)
          .some((ev) => ev.type === 'live' && ev.child.handle.id === killedWorkerId)
      ).toBe(false)
    } finally {
      observer.dispose()
    }
  })

  it('preserves drained updates and token deltas when paused during kill-metadata check or forced-start backpressure', async () => {
    const rootId = 'bb11cc22-dd33-4ee4-8ff5-001122334455'
    const workerA = '44aa55bb-66cc-4dd7-8ee8-990011223344'
    const workerB = '55bb66cc-77dd-4ee8-8ff9-001122334455'
    const fx = setupSwarmFixture('orca-agy-pause-reopen-', rootId, {
      alpha: { id: workerA, wakeMode: 'working' },
      beta: { id: workerB, wakeMode: 'working' }
    })

    const emitted: {
      type?: unknown
      childSessionId?: unknown
      started?: unknown
      tokens?: unknown
      update?: unknown
    }[] = []
    let pauseOnWorkerBStart = false
    const observer = createAntigravityChildSessionObserver(
      {
        launch: { args: ['acp'], env: {} },
        providerSessionId: rootId,
        emit: (_method, params) => {
          if (typeof params !== 'object' || params === null) {
            return
          }
          const payload = {
            type: 'type' in params ? params.type : undefined,
            childSessionId: 'childSessionId' in params ? params.childSessionId : undefined,
            started: 'started' in params ? params.started : undefined,
            tokens: 'tokens' in params ? params.tokens : undefined,
            update: 'update' in params ? params.update : undefined
          }
          emitted.push(payload)
          if (
            pauseOnWorkerBStart &&
            payload.type === 'status' &&
            payload.childSessionId === workerB &&
            payload.started === true
          ) {
            pauseOnWorkerBStart = false
            observer.pause?.()
          }
        },
        now: () => 2_000
      },
      { brainDir: fx.brainDir }
    )!

    try {
      await observer.flushForTest!()
      appendFileSync(fx.parentTranscript, RESTART_NOTICE_LINE)
      await observer.flushForTest!()
      writeFileSync(fx.membersPath, '{')

      // Case 1: Observer pauses while kill-metadata read is in flight.
      const realKillRead = subagentMetadata.readAntigravitySubagentKilled
      vi.spyOn(subagentMetadata, 'readAntigravitySubagentKilled').mockImplementationOnce(
        async (...args) => {
          observer.pause?.()
          return await realKillRead(...args)
        }
      )
      appendFileSync(
        fx.logs.alpha,
        `${JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          input_tokens: 42,
          content: 'Survived metadata-wait pause'
        })}\n`
      )
      await observer.flushForTest!()
      expect(
        emitted.some(
          (p) =>
            p.type === 'update' &&
            p.childSessionId === workerA &&
            JSON.stringify(p.update).includes('Survived metadata-wait pause')
        )
      ).toBe(false)

      observer.resume?.()
      await observer.flushForTest!()
      const alphaAfter = emitted.filter((p) => p.childSessionId === workerA)
      expect(
        alphaAfter.some(
          (p) =>
            p.type === 'update' && JSON.stringify(p.update).includes('Survived metadata-wait pause')
        )
      ).toBe(true)
      expect(alphaAfter.some((p) => p.type === 'status' && p.tokens === 42)).toBe(true)

      // Case 2: Observer pauses synchronously inside emitStatus(child, true) due to backpressure.
      pauseOnWorkerBStart = true
      appendFileSync(
        fx.logs.beta,
        `${JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          output_tokens: 77,
          content: 'Survived backpressure pause'
        })}\n`
      )
      await observer.flushForTest!()
      expect(
        emitted.some(
          (p) =>
            p.type === 'update' &&
            p.childSessionId === workerB &&
            JSON.stringify(p.update).includes('Survived backpressure pause')
        )
      ).toBe(false)

      observer.resume?.()
      await observer.flushForTest!()
      const betaAfter = emitted.filter((p) => p.childSessionId === workerB)
      expect(
        betaAfter.some(
          (p) =>
            p.type === 'update' && JSON.stringify(p.update).includes('Survived backpressure pause')
        )
      ).toBe(true)
      expect(betaAfter.some((p) => p.type === 'status' && p.tokens === 77)).toBe(true)
    } finally {
      observer.dispose()
    }
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'retains reopen evidence across retryable kill-metadata read failures without needing another transcript write',
    async () => {
      const rootId = 'cc11dd22-ee33-4ff4-8005-112233445566'
      const aliveWorkerId = '66cc77dd-88ee-4ff9-8001-223344556677'
      const killedWorkerId = '77dd88ee-99ff-4001-8002-334455667788'
      const fx = setupSwarmFixture('orca-agy-retry-reopen-', rootId, {
        alive: { id: aliveWorkerId, wakeMode: 'working' },
        killed: { id: killedWorkerId, wakeMode: 'working' }
      })
      const aliveMeta = join(fx.subMetaDir, `${aliveWorkerId}.json`)
      const killedMeta = join(fx.subMetaDir, `${killedWorkerId}.json`)
      writeFileSync(aliveMeta, subagentRecord(aliveWorkerId, 'SUBAGENT_STATE_RUNNING'))
      writeFileSync(killedMeta, subagentRecord(killedWorkerId, 'SUBAGENT_STATE_RUNNING'))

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
        { brainDir: fx.brainDir }
      )!

      try {
        await observer.flushForTest!()
        appendFileSync(fx.parentTranscript, RESTART_NOTICE_LINE)
        await observer.flushForTest!()
        const afterRestartNotice = evidence.length
        expect(translator.subagents.openIds).toEqual([])

        writeFileSync(fx.membersPath, '{')
        appendFileSync(aliveMeta, '\n')
        writeFileSync(killedMeta, subagentRecord(killedWorkerId, 'SUBAGENT_STATE_KILLED'))
        chmodSync(aliveMeta, 0o000)
        chmodSync(killedMeta, 0o000)
        lockedFiles.push(aliveMeta, killedMeta)

        appendFileSync(
          fx.logs.alive,
          `${JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', content: 'Recovered after EACCES' })}\n`
        )
        appendFileSync(
          fx.logs.killed,
          `${JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', content: 'Final killed line' })}\n`
        )
        await observer.flushForTest!()
        expect(translator.subagents.openIds).toEqual([])

        // Restore readability without any additional transcript writes.
        chmodSync(aliveMeta, 0o600)
        chmodSync(killedMeta, 0o600)
        await observer.flushForTest!()

        expect(
          evidence
            .slice(afterRestartNotice)
            .some(
              (ev) =>
                ev.type === 'live' && ev.child.handle.id === aliveWorkerId && ev.restart === true
            )
        ).toBe(true)
        expect(
          events.some(
            (ev) =>
              ev.type === 'text.delta' &&
              ev.producer?.agentId === aliveWorkerId &&
              ev.text.includes('Recovered after EACCES')
          )
        ).toBe(true)
        expect(
          evidence
            .slice(afterRestartNotice)
            .some((ev) => ev.type === 'live' && ev.child.handle.id === killedWorkerId)
        ).toBe(false)
      } finally {
        observer.dispose()
      }
    }
  )

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'keeps stopped Swarm workers terminal on roster resync when kill-metadata read is retryable, then reconciles once readable',
    async () => {
      const rootId = 'dd11ee22-ff33-4004-8115-223344556677'
      const aliveWorkerId = '88ee99ff-0011-4223-8334-445566778899'
      const killedWorkerId = '99ff0011-2233-4445-8556-667788990011'
      const fx = setupSwarmFixture('orca-agy-roster-retry-', rootId, {
        alive: { id: aliveWorkerId, wakeMode: 'mentions' },
        killed: { id: killedWorkerId, wakeMode: 'mentions' }
      })
      const aliveMeta = join(fx.subMetaDir, `${aliveWorkerId}.json`)
      const killedMeta = join(fx.subMetaDir, `${killedWorkerId}.json`)
      writeFileSync(aliveMeta, subagentRecord(aliveWorkerId, 'SUBAGENT_STATE_RUNNING'))
      writeFileSync(killedMeta, subagentRecord(killedWorkerId, 'SUBAGENT_STATE_RUNNING'))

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
        { brainDir: fx.brainDir }
      )!

      try {
        await observer.flushForTest!()
        appendFileSync(fx.parentTranscript, RESTART_NOTICE_LINE)
        await observer.flushForTest!()
        const afterRestartNotice = evidence.length
        expect(translator.subagents.openIds).toEqual([])

        appendFileSync(aliveMeta, '\n')
        writeFileSync(killedMeta, subagentRecord(killedWorkerId, 'SUBAGENT_STATE_KILLED'))
        chmodSync(aliveMeta, 0o000)
        chmodSync(killedMeta, 0o000)
        lockedFiles.push(aliveMeta, killedMeta)

        // Roster resync via swarm-activity must not reopen either worker even across >= 5 retryable failures.
        appendFileSync(
          fx.parentTranscript,
          `${JSON.stringify({
            step_index: 2,
            type: 'PLANNER_RESPONSE',
            tool_calls: [{ name: 'post_message', args: { text: '"@all check"' } }]
          })}\n`
        )
        for (let attempt = 0; attempt < 6; attempt += 1) {
          await observer.flushForTest!()
        }
        expect(translator.subagents.openIds).toEqual([])
        expect(evidence.slice(afterRestartNotice).some((ev) => ev.type === 'live')).toBe(false)

        // Restore readability without touching members.json or transcripts; next poll reconciles and reopens alive only.
        chmodSync(aliveMeta, 0o600)
        chmodSync(killedMeta, 0o600)
        await observer.flushForTest!()

        expect(
          evidence
            .slice(afterRestartNotice)
            .some(
              (ev) =>
                ev.type === 'live' &&
                ev.child.handle.id === aliveWorkerId &&
                ev.child.state === 'idle' &&
                ev.restart === true
            )
        ).toBe(true)
        expect(
          evidence
            .slice(afterRestartNotice)
            .some((ev) => ev.type === 'live' && ev.child.handle.id === killedWorkerId)
        ).toBe(false)
      } finally {
        observer.dispose()
      }
    }
  )
})
