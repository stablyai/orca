import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createAgentChildWorkAdmission } from '#shared/agent-status/child-work/agent-status-child-work-admission'
import type { AgentChildWorkEvidence } from '#shared/agent-status/child-work/agent-status-child-work-evidence'
import { reconcileAgentChildWorkEvidence } from '#shared/agent-status/child-work/agent-status-child-work-reconciliation'
import { makeStructuredAgentStatusSubject } from '#shared/agent-status/contracts/agent-status-subject'
import { createAgentStatusStore } from '#shared/agent-status/store/agent-status-store'
import { AcpSessionLaneSlot } from '../../acp/session/acp-session-lane-slot'
import { ANTIGRAVITY_ACP_DIALECT } from '../../acp/acp-dialects/antigravity-dialect'
import { AcpTimelineTranslator } from '../../acp/timeline/acp-timeline-translator'
import { antigravityTranscriptPath } from '../transcripts/antigravity-brain-paths'
import { createAntigravityChildSessionObserver } from './antigravity-child-session-observer'

const ROOT = 'f9c5f996-20ab-420b-a8a6-33381fd4d166'
const BUILDER = '11111111-2222-4333-8444-555555555555'
const WATCHER = '66666666-7777-4888-8999-aaaaaaaaaaaa'
const KILLED = '33cc44dd-55ee-4ff6-8001-112233445566'
const NAMES = new Map([
  [BUILDER, 'builder'],
  [WATCHER, 'watcher'],
  [KILLED, 'killed']
])

const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()))

const line = (entry: Record<string, unknown>) => `${JSON.stringify(entry)}\n`
const notice = (reason: string) =>
  line({
    type: 'SYSTEM_MESSAGE',
    content: `[Notice] All your subagents and background tasks have been stopped due to ${reason}`
  })

function openSwarm() {
  const brainDir = mkdtempSync(join(tmpdir(), 'orca-agy-restart-'))
  cleanups.push(() => rmSync(brainDir, { recursive: true, force: true }))
  const system = join(brainDir, ROOT, '.system_generated')
  mkdirSync(join(system, 'swarm'), { recursive: true })
  mkdirSync(join(system, 'subagents'), { recursive: true })
  for (const id of [ROOT, ...NAMES.keys()]) {
    mkdirSync(join(brainDir, id, '.system_generated', 'logs'), { recursive: true })
    writeFileSync(antigravityTranscriptPath(brainDir, id), '')
  }
  const record = (id: string, state: string) =>
    writeFileSync(
      join(system, 'subagents', `${id}.json`),
      JSON.stringify({ conversationId: id, subagentDescriptor: { typeName: 'swarm' }, state })
    )
  const roster = (modes: Record<string, string>) =>
    writeFileSync(
      join(system, 'swarm', 'members.json'),
      JSON.stringify({
        members: Object.fromEntries(
          Object.entries(modes).map(([id, mode]) => [
            NAMES.get(id),
            { conversation_id: id, phase: 'RUNNING', wake_mode: mode, killed: false }
          ])
        )
      })
    )
  const say = (id: string, content: string) =>
    appendFileSync(
      antigravityTranscriptPath(brainDir, id),
      line({ type: 'PLANNER_RESPONSE', content })
    )
  const parentSays = (text: string) =>
    appendFileSync(antigravityTranscriptPath(brainDir, ROOT), text)

  const parent = makeStructuredAgentStatusSubject(
    { executionHostId: 'local', wslDistro: null, workspaceId: '/repo', workspaceKind: 'folder' },
    'orca-session'
  )
  const store = createAgentStatusStore({ epoch: 'swarm-restart', mode: 'authority' })
  store.applyMutation({ parent: { subject: parent } })
  let minted = 0
  const admission = createAgentChildWorkAdmission(store, {
    mintChildWorkId: () => `child-${++minted}`
  })
  const reconcile = (evidence: AgentChildWorkEvidence[]) =>
    reconcileAgentChildWorkEvidence({ store, admission, parent, evidence, provider: 'antigravity' })

  /** One attachment of the chat to the agent, as each resume makes. */
  const attach = (options?: {
    hasLiveBackgroundTasks?: () => boolean
    onBackgroundTasksStopped?: (noticeTime?: number) => void
  }) => {
    const translator = new AcpTimelineTranslator({
      sessionId: ROOT,
      dialect: ANTIGRAVITY_ACP_DIALECT,
      agentName: 'Antigravity'
    })
    translator.openPrompt('turn', 1_000)
    const texts: string[] = []
    const observer = createAntigravityChildSessionObserver(
      {
        launch: { args: ['acp'], env: {} },
        providerSessionId: ROOT,
        emit: (method, params) => {
          for (const event of translator.notification(method, params, 2_000)) {
            if (event.type === 'text.delta') {
              texts.push(event.text)
            }
          }
          reconcile(translator.subagents.drainEvidence())
        },
        now: () => 2_000,
        ...(options?.hasLiveBackgroundTasks
          ? { hasLiveBackgroundTasks: options.hasLiveBackgroundTasks }
          : {}),
        ...(options?.onBackgroundTasksStopped
          ? { onBackgroundTasksStopped: options.onBackgroundTasksStopped }
          : {})
      },
      { brainDir }
    )!
    cleanups.unshift(() => observer.dispose())
    return { texts, observer, poll: () => observer.flushForTest!() }
  }
  const members = () =>
    Object.fromEntries(
      store
        .getChildren(parent)
        .map((child) => [child.description, [child.state, child.invocation.generation]])
    )
  return { attach, brainDir, members, parentSays, reconcile, record, roster, say }
}

it('reopens live Swarm members on resume without replaying them or reviving a killed one', async () => {
  const swarm = openSwarm()
  swarm.roster({ [BUILDER]: 'working', [WATCHER]: 'mentions', [KILLED]: 'working' })
  const first = swarm.attach()
  await first.poll()
  expect(swarm.members()).toEqual({
    builder: ['working', 1],
    watcher: ['idle', 1],
    killed: ['working', 1]
  })
  for (const id of NAMES.keys()) {
    swarm.record(id, id === KILLED ? 'SUBAGENT_STATE_KILLED' : 'SUBAGENT_STATE_RUNNING')
  }
  swarm.say(BUILDER, 'before resume')
  first.observer.dispose()
  swarm.reconcile([{ type: 'session-ended', observedAt: 1_500 }])

  const resumed = swarm.attach()
  await resumed.poll()
  const reopened = { builder: ['idle', 2], watcher: ['idle', 2], killed: ['done', 1] }
  expect(swarm.members()).toEqual(reopened)
  swarm.say(BUILDER, 'after resume')
  await resumed.poll()
  expect(swarm.members()).toEqual({ ...reopened, builder: ['working', 2] })
  expect(resumed.texts).toEqual(['after resume'])
})

it('parks Swarm members on a server restart until they run again', async () => {
  const swarm = openSwarm()
  swarm.roster({ [BUILDER]: 'working', [WATCHER]: 'mentions', [KILLED]: 'working' })
  const { poll } = swarm.attach()
  await poll()
  swarm.say(BUILDER, 'before restart')
  swarm.record(KILLED, 'SUBAGENT_STATE_KILLED')
  swarm.parentSays(notice('server restart'))
  await poll()
  const parked = { builder: ['idle', 1], watcher: ['idle', 1], killed: ['done', 1] }
  expect(swarm.members()).toEqual(parked)
  // The roster keeps the interrupted turn's wake mode, so rewriting it proves no work.
  swarm.roster({ [BUILDER]: 'working', [WATCHER]: 'anything', [KILLED]: 'working' })
  await poll()
  expect(swarm.members()).toEqual(parked)
  swarm.say(BUILDER, 'after restart')
  await poll()
  expect(swarm.members()).toEqual({ ...parked, builder: ['working', 1] })
})

it('leaves members the user cancelled stopped through a server restart', async () => {
  const swarm = openSwarm()
  swarm.roster({ [BUILDER]: 'working' })
  const { poll } = swarm.attach()
  await poll()
  swarm.parentSays(notice('user force cancellation'))
  await poll()
  swarm.parentSays(notice('server restart'))
  await poll()
  await poll()
  expect(swarm.members()).toEqual({ builder: ['done', 1] })
})

it.each(['user force cancellation', 'server restart'])(
  'reopens a member idle when its last run ended by %s before the resume',
  async (reason) => {
    const swarm = openSwarm()
    swarm.roster({ [BUILDER]: 'working' })
    swarm.record(BUILDER, 'SUBAGENT_STATE_RUNNING')
    const first = swarm.attach()
    await first.poll()
    swarm.say(BUILDER, 'before resume')
    await first.poll()
    expect(swarm.members()).toEqual({ builder: ['working', 1] })
    swarm.parentSays(notice(reason))
    if (reason === 'user force cancellation') {
      await first.poll()
      expect(swarm.members()).toEqual({ builder: ['done', 1] })
    }
    first.observer.dispose()
    swarm.reconcile([{ type: 'session-ended', observedAt: 1_500 }])

    const resumed = swarm.attach()
    for (let tick = 0; tick < 3; tick += 1) {
      await resumed.poll()
      expect(swarm.members()).toEqual({ builder: ['idle', 2] })
    }
  }
)

it('keeps a member idle while it reads a long backlog from before a server restart', async () => {
  const swarm = openSwarm()
  swarm.roster({ [BUILDER]: 'working' })
  const { poll, texts } = swarm.attach()
  await poll()
  for (let index = 0; index < 5; index += 1) {
    swarm.say(BUILDER, `${index}`.repeat(1024 * 1024))
  }
  swarm.parentSays(notice('server restart'))
  for (let tick = 0; tick < 4; tick += 1) {
    await poll()
    expect(swarm.members()).toEqual({ builder: ['idle', 1] })
  }
  expect(texts).toHaveLength(5)
  swarm.say(BUILDER, 'after restart')
  await poll()
  expect(swarm.members()).toEqual({ builder: ['working', 1] })
})

it('keeps a member working when it joined after an unread server restart notice', async () => {
  const swarm = openSwarm()
  const { poll } = swarm.attach()
  await poll()
  swarm.parentSays(notice('server restart'))
  swarm.roster({ [BUILDER]: 'working' })
  await poll()
  expect(swarm.members()).toEqual({ builder: ['working', 1] })
  swarm.parentSays(notice('server restart'))
  await poll()
  expect(swarm.members()).toEqual({ builder: ['idle', 1] })
})

it('signals background task settlement on restart/cancellation notices, not manage_subagents kill_all', async () => {
  const swarm = openSwarm()
  let stopped = 0
  let hasLive = true
  const { observer, poll } = swarm.attach({
    hasLiveBackgroundTasks: () => hasLive,
    onBackgroundTasksStopped: () => {
      stopped += 1
      hasLive = false
    }
  })
  await observer.readyForTest
  observer.observeBackgroundTasks?.()
  await poll()
  expect(stopped).toBe(0)

  swarm.parentSays(
    line({
      type: 'PLANNER_RESPONSE',
      tool_calls: [{ name: 'manage_subagents', args: { Action: '"kill_all"' } }]
    })
  )
  await poll()
  expect(stopped).toBe(0)

  swarm.parentSays(notice('server restart'))
  await poll()
  expect(stopped).toBe(1)

  hasLive = true
  swarm.parentSays(notice('user force cancellation'))
  await poll()
  expect(stopped).toBe(2)
})

it('arms polling from ordinary session/update frames with no swarm file or subagents', async () => {
  const swarm = openSwarm()
  const translator = new AcpTimelineTranslator({
    sessionId: ROOT,
    dialect: ANTIGRAVITY_ACP_DIALECT,
    agentName: 'Antigravity'
  })
  translator.openPrompt('turn', 1_000)
  const slot = new AcpSessionLaneSlot()
  let observerReady: Promise<void> | undefined
  let settled = 0
  const lane = {
    translator,
    openTurnId: 'turn',
    backpressure: {
      isBackpressured: false,
      onChange: () => () => {}
    },
    apply: () => {},
    settleInTurnBackgroundTasks: (at: number, notStartedAfter?: number) => {
      const updates = translator.backgroundTasks.settleAllInTurn('idle', at, notStartedAfter)
      if (updates.length > 0) {
        settled += updates.length
        translator.backgroundTasks.translate(updates, { thread: ROOT }, at)
      }
    }
  }
  slot.open({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal lane stub exercises slot.observeUpdate and background task settlement without a journal sink.
    lane: lane as unknown as Parameters<AcpSessionLaneSlot['open']>[0]['lane'],
    launch: {
      args: ['acp'],
      env: {},
      spec: {
        observeChildSessions: (observerInput) => {
          const observer = createAntigravityChildSessionObserver(observerInput, {
            brainDir: swarm.brainDir,
            activePollMs: 15,
            idleSwarmPollMs: 15
          })!
          observerReady = observer.readyForTest
          cleanups.unshift(() => observer.dispose())
          return observer
        }
      }
    },
    providerSessionId: ROOT,
    attaching: false,
    onReplayOverflow: () => {},
    now: () => 2_000
  })
  cleanups.unshift(() => slot.clear())
  await observerReady

  const toolUpdate = {
    sessionUpdate: 'tool_call' as const,
    toolCallId: 'call_bg',
    name: 'run_command',
    kind: 'execute' as const,
    status: 'in_progress' as const,
    title: 'sleep 600',
    rawInput: { CommandLine: 'sleep 600', WaitMsBeforeAsync: 500 }
  }
  const chunkUpdate = {
    sessionUpdate: 'agent_message_chunk' as const,
    content: { type: 'text' as const, text: 'Started.' }
  }
  translator.notification('session/update', { sessionId: ROOT, update: toolUpdate }, 1_100)
  slot.observeUpdate({ sessionId: ROOT, update: toolUpdate })
  translator.notification('session/update', { sessionId: ROOT, update: chunkUpdate }, 1_600)
  expect(translator.backgroundTasks.hasLiveRunning).toBe(true)
  slot.observeUpdate({ sessionId: ROOT, update: chunkUpdate })

  swarm.parentSays(notice('server restart'))
  const deadline = Date.now() + 2_000
  while (translator.backgroundTasks.hasLiveRunning && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 15))
  }
  expect(settled).toBe(1)
  expect(translator.backgroundTasks.hasLiveRunning).toBe(false)
  expect(translator.backgroundTasks.runningIds).toEqual([])
})

it('uses transcript created_at as cutoff for background tasks while still halting Swarm on server restart', async () => {
  const swarm = openSwarm()
  swarm.roster({ [BUILDER]: 'working' })
  const translator = new AcpTimelineTranslator({
    sessionId: ROOT,
    dialect: ANTIGRAVITY_ACP_DIALECT,
    agentName: 'Antigravity'
  })
  translator.openPrompt('turn', 1_000)
  const startBackground = (toolCallId: string, at: number) => {
    translator.notification(
      'session/update',
      {
        sessionId: ROOT,
        update: {
          sessionUpdate: 'tool_call',
          toolCallId,
          name: 'run_command',
          kind: 'execute',
          status: 'in_progress',
          title: 'sleep 600',
          rawInput: { CommandLine: 'sleep 600', WaitMsBeforeAsync: 500 }
        }
      },
      at
    )
    translator.notification(
      'session/update',
      {
        sessionId: ROOT,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Waiting.' }
        }
      },
      at + 100
    )
  }
  const cutoffs: (number | undefined)[] = []
  const { poll } = swarm.attach({
    hasLiveBackgroundTasks: () => translator.backgroundTasks.hasLiveRunning,
    onBackgroundTasksStopped: (cutoff) => {
      cutoffs.push(cutoff)
      const updates = translator.backgroundTasks.settleAllInTurn('idle', 6_000, cutoff)
      translator.backgroundTasks.translate(updates, { thread: ROOT }, 6_000)
    }
  })
  await poll()
  swarm.say(BUILDER, 'working')
  await poll()
  expect(swarm.members()).toEqual({ builder: ['working', 1] })

  startBackground('call_old', 1_000)
  startBackground('call_new', 5_000)
  expect(translator.backgroundTasks.runningIds).toEqual(['call_old', 'call_new'])

  const t1 = 3_000
  swarm.parentSays(
    line({
      type: 'SYSTEM_MESSAGE',
      created_at: new Date(t1).toISOString(),
      content:
        '[Notice] All your subagents and background tasks have been stopped due to server restart'
    })
  )
  await poll()
  expect(cutoffs).toEqual([t1])
  expect(translator.backgroundTasks.runningIds).toEqual(['call_new'])
  // haltSwarmForServerRestart still ran because transcript noticeTime remained undefined.
  expect(swarm.members()).toEqual({ builder: ['idle', 1] })

  swarm.parentSays(
    line({
      type: 'SYSTEM_MESSAGE',
      created_at: 'not-a-date',
      content:
        '[Notice] All your subagents and background tasks have been stopped due to user force cancellation'
    })
  )
  await poll()
  expect(cutoffs).toEqual([t1, undefined])
  expect(translator.backgroundTasks.runningIds).toEqual([])
})
