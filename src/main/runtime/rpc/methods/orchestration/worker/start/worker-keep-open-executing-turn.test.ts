import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Automation } from '#shared/automations/automation-definition'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { formatOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import type * as BotSessionTabs from '../../../../../../bots/chats/bot-session-tabs'
import type * as BotReadFor from '../../../../../../bots/turns/bot-read-for'
import type * as SessionRegistry from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { turnAutomations } from '../../../../../../connector-cloud/connector-turn-automations'
import { deliveryNote } from '../../../../../../connector-cloud/connector-delivery-notes'
import { captureAutomationRunMessage } from '../../../../../../automations/automation-run-message-capture'
import { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { createWorkerReleaseFixture, isStartReceipt } from '../release/worker-release.test-fixture'
import { startWorker } from '../worker-start-method'

const { botOfSessionMock, startedWorkIsForMock, publishedWorkMock } = vi.hoisted(() => ({
  botOfSessionMock: vi.fn<typeof BotSessionTabs.botOfSession>(() => null),
  startedWorkIsForMock: vi.fn<typeof BotReadFor.startedWorkIsFor>(async () => undefined),
  publishedWorkMock: vi.fn<
    (sessionId: string) =>
      | {
          working: boolean
          activeTurn: { item: AgentJournalRenderItem; turnId: string } | null
          activeTurnOpener?: AgentJournalRenderItem | null
          activeTurnAutomationIds?: string[]
          activeTurnAutomationKeepWorkersOpenIds?: string[]
        }
      | undefined
  >(() => undefined)
}))

vi.mock('../../../../../../bots/chats/bot-session-tabs', async (original) => ({
  ...(await original<typeof BotSessionTabs>()),
  botOfSession: botOfSessionMock
}))

vi.mock('../../../../../../bots/turns/bot-read-for', async (original) => ({
  ...(await original<typeof BotReadFor>()),
  startedWorkIsFor: startedWorkIsForMock
}))

vi.mock(
  '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry',
  async (original) => ({
    ...(await original<typeof SessionRegistry>()),
    getStructuredAgentSessionHost: () => ({
      publishedWork: publishedWorkMock,
      deps: {
        store: {
          getRecord: () => null,
          getConversation: () => null,
          listConversations: () => [],
          getVisibleSessionTabIndex: () => null
        }
      }
    })
  })
)

const HOME_SESSION = testOrcaSessionId('6a1f6c2e-8b3d-4e7a-9c15-0d2b6e8f1a42')
const HOME_ADDRESS = formatOrcaSessionAddress(HOME_SESSION)

function makeAutomation(overrides: Partial<Automation> = {}): Automation {
  return {
    id: 'auto-keep',
    name: 'Keep workers open automation',
    prompt: 'Fix issues',
    precheck: null,
    agentId: 'codex',
    projectId: 'repo-1',
    executionTargetType: 'local',
    executionTargetId: 'local',
    schedulerOwner: 'local_host_service',
    workspaceMode: 'existing',
    workspaceId: 'repo::worktree',
    baseBranch: null,
    reuseSession: false,
    keepWorkersOpen: false,
    timezone: 'UTC',
    rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
    dtstart: 1_700_000_000_000,
    enabled: true,
    nextRunAt: 1_700_000_000_000,
    missedRunPolicy: 'run_once_within_grace',
    missedRunGraceMinutes: 720,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...overrides
  }
}

function makeRun(overrides: Partial<AutomationRun> = {}): AutomationRun {
  return {
    id: 'run-1',
    automationId: 'auto-keep',
    title: 'Run 1',
    scheduledFor: 1_700_000_000_000,
    status: 'dispatched',
    trigger: 'scheduled',
    workspaceId: 'repo::worktree',
    sessionKind: 'chat',
    chatSessionId: null,
    terminalSessionId: null,
    terminalPaneKey: null,
    terminalPtyId: null,
    outputSnapshot: null,
    precheckResult: null,
    usage: null,
    error: null,
    startedAt: 1_700_000_000_000,
    dispatchedAt: 1_700_000_000_000,
    createdAt: 1_700_000_000_000,
    ...overrides
  }
}

afterEach(() => {
  botOfSessionMock.mockReset().mockReturnValue(null)
  startedWorkIsForMock.mockReset().mockResolvedValue(undefined)
  publishedWorkMock.mockReset().mockReturnValue(undefined)
  vi.restoreAllMocks()
})

describe('executing-turn automation keepWorkersOpen lookup in shared bot chats', () => {
  it('propagates keepWorkersOpen for handledInTurn connector automations only while that executing turn runs', async () => {
    const { db, runtime } = createWorkerReleaseFixture()
    try {
      expect(db).toBeInstanceOf(OrchestrationDb)
      const bot = makeTestBot({ id: 'bot-1', chatSessionId: HOME_SESSION })
      botOfSessionMock.mockImplementation((_bots, sessionId) =>
        sessionId === HOME_SESSION ? bot : null
      )
      const automation = makeAutomation({
        id: 'auto-in-turn',
        name: 'Triage alert',
        prompt: 'Inspect alert with a worker',
        keepWorkersOpen: true,
        bot: { botId: 'bot-1', runsIn: 'new', resultsTo: 'chat' },
        on: [{ id: 'trig-1', source: 'slack', event: 'message' }]
      })
      const inTurn = turnAutomations(
        [automation],
        [bot],
        [
          {
            automationId: 'auto-in-turn',
            triggerId: 'trig-1',
            botId: 'bot-1',
            event: {
              key: 'ev-1',
              actorId: 'U1',
              occurredAt: 1_700_000_000_000
            }
          }
        ],
        {
          takes: () => true,
          run: async () => undefined
        }
      )
      expect(inTurn).not.toBeNull()
      const noted = deliveryNote({}, [], inTurn)
      expect(noted).toMatchObject({ turnAutomationIds: ['auto-in-turn'] })

      vi.spyOn(runtime.parts.commands.automations, 'list').mockReturnValue([automation])
      // recordRunInTurn immediately marks handledInTurn runs as completed.
      vi.spyOn(runtime.parts.commands.automations, 'listRuns').mockReturnValue([
        makeRun({
          id: 'run-in-turn',
          automationId: 'auto-in-turn',
          status: 'completed',
          handledInTurn: true,
          sessionKind: 'chat',
          chatSessionId: HOME_SESSION
        })
      ])

      const caller = {
        address: HOME_ADDRESS,
        terminalHandle: null,
        paneKey: null,
        orcaSessionId: HOME_SESSION,
        sessionId: HOME_SESSION,
        workspaceId: 'repo::worktree'
      }
      const turnItem: AgentJournalRenderItem = {
        itemId: 'turn-1',
        revision: 1,
        sequence: 1,
        observedAt: 1,
        body: { kind: 'turn', turnId: 'turn-1', state: 'running' }
      }
      publishedWorkMock.mockReturnValue({
        working: true,
        activeTurn: { item: turnItem, turnId: 'turn-1' },
        activeTurnAutomationIds: ['auto-in-turn'],
        activeTurnOpener: {
          itemId: 'msg-1',
          revision: 1,
          sequence: 0,
          observedAt: 1,
          body: {
            kind: 'message',
            role: 'user',
            blocks: [{ type: 'text', text: 'alert' }],
            origin: 'connector'
          }
        }
      })

      const duringTurn = await startWorker(
        { from: HOME_ADDRESS, spec: 'Investigate in-turn alert', agent: 'codex' },
        { runtime, orchestrationCaller: caller }
      )
      expect(duringTurn).toMatchObject({ state: 'ready', keepOpenByDefault: true })
      if (isStartReceipt(duringTurn)) {
        const dispatch = db.dispatches.getDispatchContextById(duringTurn.dispatchId)!
        db.workerReports.settleWorkerReport({
          taskId: dispatch.task_id,
          dispatchId: duringTurn.dispatchId,
          outcome: 'succeeded',
          result: 'Done'
        })
      }

      // Once that turn ends, provenance expires and a later ordinary turn does not inherit keep-open.
      publishedWorkMock.mockReturnValue({
        working: true,
        activeTurn: { item: { ...turnItem, itemId: 'turn-2' }, turnId: 'turn-2' },
        activeTurnAutomationIds: [],
        activeTurnOpener: {
          itemId: 'msg-2',
          revision: 1,
          sequence: 2,
          observedAt: 2,
          body: {
            kind: 'message',
            role: 'user',
            blocks: [{ type: 'text', text: 'normal follow-up message' }]
          }
        }
      })
      const afterTurn = await startWorker(
        { from: HOME_ADDRESS, spec: 'Manual work after turn ended', agent: 'codex' },
        { runtime, orchestrationCaller: caller }
      )
      expect(afterTurn).toMatchObject({ state: 'ready', keepOpenByDefault: false })
    } finally {
      db.close()
    }
  })

  it('resolves shared bot chat provenance from the executing turn rather than a queued automation run', async () => {
    const { db, runtime } = createWorkerReleaseFixture()
    try {
      const bot = makeTestBot({ id: 'bot-1', chatSessionId: HOME_SESSION })
      botOfSessionMock.mockImplementation((_bots, sessionId) =>
        sessionId === HOME_SESSION ? bot : null
      )
      vi.spyOn(runtime.parts.commands.automations, 'list').mockReturnValue([
        makeAutomation({
          id: 'auto-a',
          name: 'Automation A',
          keepWorkersOpen: true,
          bot: { botId: 'bot-1', runsIn: 'chat', resultsTo: 'chat' }
        }),
        makeAutomation({
          id: 'auto-b',
          name: 'Automation B',
          keepWorkersOpen: false,
          bot: { botId: 'bot-1', runsIn: 'chat', resultsTo: 'chat' }
        })
      ])
      // Both A (running) and B (queued behind A) are non-final 'dispatched', with B newer.
      vi.spyOn(runtime.parts.commands.automations, 'listRuns').mockReturnValue([
        makeRun({
          id: 'run-a',
          automationId: 'auto-a',
          status: 'dispatched',
          dispatchedAt: 1_700_000_001_000,
          chatSessionId: HOME_SESSION
        }),
        makeRun({
          id: 'run-b',
          automationId: 'auto-b',
          status: 'dispatched',
          dispatchedAt: 1_700_000_002_000,
          chatSessionId: HOME_SESSION
        })
      ])

      const caller = {
        address: HOME_ADDRESS,
        terminalHandle: null,
        paneKey: null,
        orcaSessionId: HOME_SESSION,
        sessionId: HOME_SESSION,
        workspaceId: 'repo::worktree'
      }
      const turnItem: AgentJournalRenderItem = {
        itemId: 'turn-a',
        revision: 1,
        sequence: 1,
        observedAt: 1,
        body: { kind: 'turn', turnId: 'turn-a', state: 'running' }
      }
      publishedWorkMock.mockReturnValue({
        working: true,
        activeTurn: { item: turnItem, turnId: 'turn-a' },
        activeTurnAutomationIds: ['auto-a'],
        activeTurnOpener: null
      })

      const duringA = await startWorker(
        { from: HOME_ADDRESS, spec: 'Worker during running Automation A', agent: 'codex' },
        { runtime, orchestrationCaller: caller }
      )
      expect(duringA).toMatchObject({ state: 'ready', keepOpenByDefault: true })
      if (isStartReceipt(duringA)) {
        const dispatch = db.dispatches.getDispatchContextById(duringA.dispatchId)!
        db.workerReports.settleWorkerReport({
          taskId: dispatch.task_id,
          dispatchId: duringA.dispatchId,
          outcome: 'succeeded',
          result: 'Done'
        })
      }

      // Once A finishes and queued B starts executing, workers inherit B's keepWorkersOpen: false.
      publishedWorkMock.mockReturnValue({
        working: true,
        activeTurn: { item: { ...turnItem, itemId: 'turn-b' }, turnId: 'turn-b' },
        activeTurnAutomationIds: ['auto-b'],
        activeTurnOpener: null
      })
      const duringB = await startWorker(
        { from: HOME_ADDRESS, spec: 'Worker during queued Automation B', agent: 'codex' },
        { runtime, orchestrationCaller: caller }
      )
      expect(duringB).toMatchObject({ state: 'ready', keepOpenByDefault: false })
    } finally {
      db.close()
    }
  })

  it('retains keepWorkersOpen for an executing one-shot automation whose definition is deleted mid-turn', async () => {
    const { db, runtime } = createWorkerReleaseFixture()
    try {
      const bot = makeTestBot({ id: 'bot-1', chatSessionId: HOME_SESSION })
      botOfSessionMock.mockImplementation((_bots, sessionId) =>
        sessionId === HOME_SESSION ? bot : null
      )
      const oneShot = makeAutomation({
        id: 'auto-one-shot',
        name: 'One-shot alert check',
        prompt: 'Investigate once',
        keepWorkersOpen: true,
        bot: { botId: 'bot-1', runsIn: 'chat', resultsTo: 'chat' },
        on: [{ id: 'trig-1', source: 'slack', event: 'message' }]
      })
      const inTurn = turnAutomations(
        [oneShot],
        [bot],
        [
          {
            automationId: 'auto-one-shot',
            triggerId: 'trig-1',
            botId: 'bot-1',
            event: { key: 'ev-one-shot', actorId: 'U1', occurredAt: 1_700_000_000_000 }
          }
        ],
        { takes: () => true, run: async () => undefined }
      )
      expect(inTurn).not.toBeNull()
      const noted = deliveryNote({}, [], inTurn)
      expect(noted).toMatchObject({
        turnAutomationIds: ['auto-one-shot'],
        turnAutomationKeepWorkersOpenIds: ['auto-one-shot']
      })

      const runMessage = captureAutomationRunMessage(
        oneShot,
        makeRun({ id: 'run-one-shot', automationId: 'auto-one-shot', trigger: 'event' }),
        oneShot.prompt,
        null
      )
      expect(runMessage).toMatchObject({
        automation: { id: 'auto-one-shot' },
        keepWorkersOpen: true
      })

      // The one-shot definition was deleted by the scheduler before this turn spawned its first worker.
      vi.spyOn(runtime.parts.commands.automations, 'list').mockReturnValue([])
      vi.spyOn(runtime.parts.commands.automations, 'listRuns').mockReturnValue([])

      const caller = {
        address: HOME_ADDRESS,
        terminalHandle: null,
        paneKey: null,
        orcaSessionId: HOME_SESSION,
        sessionId: HOME_SESSION,
        workspaceId: 'repo::worktree'
      }
      const turnItem: AgentJournalRenderItem = {
        itemId: 'turn-oneshot',
        revision: 1,
        sequence: 1,
        observedAt: 1,
        body: { kind: 'turn', turnId: 'turn-oneshot', state: 'running' }
      }
      publishedWorkMock.mockReturnValue({
        working: true,
        activeTurn: { item: turnItem, turnId: 'turn-oneshot' },
        activeTurnAutomationIds: ['auto-one-shot'],
        activeTurnOpener: {
          itemId: 'msg-oneshot',
          revision: 1,
          sequence: 0,
          observedAt: 1,
          body: {
            kind: 'message',
            role: 'user',
            blocks: [{ type: 'text', text: oneShot.prompt }],
            origin: 'automation-run',
            automationRun: runMessage
          }
        }
      })

      const duringOneShot = await startWorker(
        { from: HOME_ADDRESS, spec: 'Worker during deleted one-shot turn', agent: 'codex' },
        { runtime, orchestrationCaller: caller }
      )
      expect(duringOneShot).toMatchObject({ state: 'ready', keepOpenByDefault: true })
      if (isStartReceipt(duringOneShot)) {
        const dispatch = db.dispatches.getDispatchContextById(duringOneShot.dispatchId)!
        db.workerReports.settleWorkerReport({
          taskId: dispatch.task_id,
          dispatchId: duringOneShot.dispatchId,
          outcome: 'succeeded',
          result: 'Done'
        })
      }

      // Connector handledInTurn one-shot whose opener carries only snapshotted turnAutomationKeepWorkersOpenIds.
      publishedWorkMock.mockReturnValue({
        working: true,
        activeTurn: { item: { ...turnItem, itemId: 'turn-oneshot-2' }, turnId: 'turn-oneshot-2' },
        activeTurnAutomationIds: ['auto-one-shot'],
        activeTurnAutomationKeepWorkersOpenIds: ['auto-one-shot'],
        activeTurnOpener: {
          itemId: 'msg-oneshot-2',
          revision: 1,
          sequence: 2,
          observedAt: 2,
          body: {
            kind: 'message',
            role: 'user',
            blocks: [{ type: 'text', text: 'slack alert' }],
            origin: 'connector'
          }
        }
      })
      const duringConnectorOneShot = await startWorker(
        { from: HOME_ADDRESS, spec: 'Worker during deleted connector one-shot', agent: 'codex' },
        { runtime, orchestrationCaller: caller }
      )
      expect(duringConnectorOneShot).toMatchObject({ state: 'ready', keepOpenByDefault: true })
      if (isStartReceipt(duringConnectorOneShot)) {
        const dispatch = db.dispatches.getDispatchContextById(duringConnectorOneShot.dispatchId)!
        db.workerReports.settleWorkerReport({
          taskId: dispatch.task_id,
          dispatchId: duringConnectorOneShot.dispatchId,
          outcome: 'succeeded',
          result: 'Done'
        })
      }

      // When an automation definition still exists and is toggled to false, the live config governs.
      vi.spyOn(runtime.parts.commands.automations, 'list').mockReturnValue([
        makeAutomation({ id: 'auto-one-shot', keepWorkersOpen: false })
      ])
      const afterToggleOff = await startWorker(
        {
          from: HOME_ADDRESS,
          spec: 'Worker after live automation disabled keepOpen',
          agent: 'codex'
        },
        { runtime, orchestrationCaller: caller }
      )
      expect(afterToggleOff).toMatchObject({ state: 'ready', keepOpenByDefault: false })
      if (isStartReceipt(afterToggleOff)) {
        const dispatch = db.dispatches.getDispatchContextById(afterToggleOff.dispatchId)!
        db.workerReports.settleWorkerReport({
          taskId: dispatch.task_id,
          dispatchId: afterToggleOff.dispatchId,
          outcome: 'succeeded',
          result: 'Done'
        })
      }

      // After the turn ends, a normal user turn in the shared bot chat inherits nothing.
      vi.spyOn(runtime.parts.commands.automations, 'list').mockReturnValue([])
      publishedWorkMock.mockReturnValue({
        working: true,
        activeTurn: { item: { ...turnItem, itemId: 'turn-normal' }, turnId: 'turn-normal' },
        activeTurnAutomationIds: [],
        activeTurnAutomationKeepWorkersOpenIds: [],
        activeTurnOpener: {
          itemId: 'msg-normal',
          revision: 1,
          sequence: 3,
          observedAt: 3,
          body: {
            kind: 'message',
            role: 'user',
            blocks: [{ type: 'text', text: 'normal user chat' }]
          }
        }
      })
      const afterTurnEnded = await startWorker(
        { from: HOME_ADDRESS, spec: 'Normal turn after one-shot completed', agent: 'codex' },
        { runtime, orchestrationCaller: caller }
      )
      expect(afterTurnEnded).toMatchObject({ state: 'ready', keepOpenByDefault: false })
    } finally {
      db.close()
    }
  })
})
