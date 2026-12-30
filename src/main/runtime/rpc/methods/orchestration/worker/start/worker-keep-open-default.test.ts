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
import { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import {
  coordinatorPaneKey,
  createWorkerReleaseFixture,
  isStartReceipt
} from '../release/worker-release.test-fixture'
import { startWorker } from '../worker-start-method'
import {
  coordinatorKeepOpenByDefault,
  workerKeepOpenByDefault,
  type AutomationKeepWorkersOpenLookup
} from './worker-keep-open-default'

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

const BOT_SESSION = testOrcaSessionId('5a1f6c2e-8b3d-4e7a-9c15-0d2b6e8f1a41')
const BOT_ADDRESS = formatOrcaSessionAddress(BOT_SESSION)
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

describe('worker keep-open inheritance from automations', () => {
  it('keeps workers open without autoReleaseAt when spawned from a bot automation with keepWorkersOpen: true', async () => {
    const { db, runtime } = createWorkerReleaseFixture()
    try {
      const bot = makeTestBot({ id: 'bot-1', chatSessionId: HOME_SESSION })
      botOfSessionMock.mockImplementation((_bots, sessionId) =>
        sessionId === BOT_SESSION || sessionId === HOME_SESSION ? bot : null
      )
      db.botConversationActsFor.recordBotConversationActsFor(BOT_SESSION, {
        actsFor: [{ kind: 'owner' }],
        automationId: 'auto-keep'
      })
      vi.spyOn(runtime.parts.commands.automations, 'list').mockReturnValue([
        makeAutomation({
          id: 'auto-keep',
          keepWorkersOpen: true,
          bot: { botId: 'bot-1', runsIn: 'new', resultsTo: 'chat' }
        })
      ])
      vi.spyOn(runtime.parts.commands.automations, 'listRuns').mockReturnValue([])

      const receipt = await startWorker(
        { from: BOT_ADDRESS, spec: 'Investigate bug', agent: 'codex' },
        {
          runtime,
          orchestrationCaller: {
            address: BOT_ADDRESS,
            terminalHandle: null,
            paneKey: null,
            orcaSessionId: BOT_SESSION,
            sessionId: BOT_SESSION,
            workspaceId: 'repo::worktree'
          }
        }
      )

      expect(isStartReceipt(receipt)).toBe(true)
      if (!isStartReceipt(receipt)) {
        return
      }
      expect(receipt).toMatchObject({ state: 'ready', keepOpenByDefault: true })

      const beforeSettle = db.workerTerminals.getWorkerTerminalResourceByOwner(receipt.dispatchId)
      expect(beforeSettle?.release_state).toBe('retained')
      expect(beforeSettle?.auto_release_at).toBeNull()

      const dispatch = db.dispatches.getDispatchContextById(receipt.dispatchId)!
      const settled = db.workerReports.settleWorkerReport({
        taskId: dispatch.task_id,
        dispatchId: receipt.dispatchId,
        outcome: 'succeeded',
        result: 'Fixed'
      })
      expect(settled.action).toBe('settled')

      const afterSettle = db.workerTerminals.getWorkerTerminalResourceByOwner(receipt.dispatchId)
      expect(afterSettle?.release_state).toBe('retained')
      expect(afterSettle?.auto_release_at).toBeNull()
    } finally {
      db.close()
    }
  })

  it('preserves autoReleaseAt when the automation has keepWorkersOpen: false or unset', async () => {
    const { db, runtime } = createWorkerReleaseFixture()
    try {
      const bot = makeTestBot({ id: 'bot-1', chatSessionId: HOME_SESSION })
      botOfSessionMock.mockImplementation((_bots, sessionId) =>
        sessionId === BOT_SESSION || sessionId === HOME_SESSION ? bot : null
      )
      db.botConversationActsFor.recordBotConversationActsFor(BOT_SESSION, {
        actsFor: [{ kind: 'owner' }],
        automationId: 'auto-default'
      })
      vi.spyOn(runtime.parts.commands.automations, 'list').mockReturnValue([
        makeAutomation({
          id: 'auto-default',
          keepWorkersOpen: false,
          bot: { botId: 'bot-1', runsIn: 'new', resultsTo: 'chat' }
        })
      ])
      vi.spyOn(runtime.parts.commands.automations, 'listRuns').mockReturnValue([])

      const receipt = await startWorker(
        { from: BOT_ADDRESS, spec: 'Investigate bug', agent: 'codex' },
        {
          runtime,
          orchestrationCaller: {
            address: BOT_ADDRESS,
            terminalHandle: null,
            paneKey: null,
            orcaSessionId: BOT_SESSION,
            sessionId: BOT_SESSION,
            workspaceId: 'repo::worktree'
          }
        }
      )

      expect(isStartReceipt(receipt)).toBe(true)
      if (!isStartReceipt(receipt)) {
        return
      }
      expect(receipt).toMatchObject({ state: 'ready', keepOpenByDefault: false })

      const dispatch = db.dispatches.getDispatchContextById(receipt.dispatchId)!
      db.workerReports.settleWorkerReport({
        taskId: dispatch.task_id,
        dispatchId: receipt.dispatchId,
        outcome: 'succeeded',
        result: 'Done'
      })

      const afterSettle = db.workerTerminals.getWorkerTerminalResourceByOwner(receipt.dispatchId)
      expect(afterSettle?.release_state).toBe('not_requested')
      expect(afterSettle?.auto_release_at).not.toBeNull()
    } finally {
      db.close()
    }
  })

  it('keeps workers open for terminal automations and honors explicit keepOpen: false override', async () => {
    const { db, runtime } = createWorkerReleaseFixture()
    try {
      vi.spyOn(runtime.parts.commands.automations, 'list').mockReturnValue([
        makeAutomation({ id: 'auto-term', keepWorkersOpen: true })
      ])
      vi.spyOn(runtime.parts.commands.automations, 'listRuns').mockReturnValue([
        makeRun({
          id: 'run-term',
          automationId: 'auto-term',
          sessionKind: 'terminal',
          terminalPaneKey: coordinatorPaneKey
        })
      ])

      const inherited = await startWorker(
        { from: 'term_coord', spec: 'Terminal automation task', agent: 'codex' },
        { runtime }
      )
      expect(isStartReceipt(inherited)).toBe(true)
      if (!isStartReceipt(inherited)) {
        return
      }
      expect(inherited).toMatchObject({ state: 'ready', keepOpenByDefault: true })
      const inheritedDispatch = db.dispatches.getDispatchContextById(inherited.dispatchId)!
      db.workerReports.settleWorkerReport({
        taskId: inheritedDispatch.task_id,
        dispatchId: inherited.dispatchId,
        outcome: 'succeeded',
        result: 'Done'
      })
      expect(
        db.workerTerminals.getWorkerTerminalResourceByOwner(inherited.dispatchId)?.auto_release_at
      ).toBeNull()

      // Explicit keepOpen: false overrides the automation setting.
      const overridden = await startWorker(
        { from: 'term_coord', spec: 'Override task', agent: 'codex', keepOpen: false },
        { runtime }
      )
      expect(isStartReceipt(overridden)).toBe(true)
      if (!isStartReceipt(overridden)) {
        return
      }
      expect(overridden).toMatchObject({ state: 'ready', keepOpenByDefault: false })
      const overriddenDispatch = db.dispatches.getDispatchContextById(overridden.dispatchId)!
      db.workerReports.settleWorkerReport({
        taskId: overriddenDispatch.task_id,
        dispatchId: overridden.dispatchId,
        outcome: 'succeeded',
        result: 'Done'
      })
      expect(
        db.workerTerminals.getWorkerTerminalResourceByOwner(overridden.dispatchId)?.auto_release_at
      ).not.toBeNull()
    } finally {
      db.close()
    }
  })

  it('inherits keepOpen for retries (--retry-of) inside a keepWorkersOpen automation', async () => {
    const { db, runtime } = createWorkerReleaseFixture()
    try {
      vi.spyOn(runtime.parts.commands.automations, 'list').mockReturnValue([
        makeAutomation({ id: 'auto-retry', keepWorkersOpen: true })
      ])
      vi.spyOn(runtime.parts.commands.automations, 'listRuns').mockReturnValue([
        makeRun({
          id: 'run-retry',
          automationId: 'auto-retry',
          sessionKind: 'terminal',
          terminalPaneKey: coordinatorPaneKey
        })
      ])

      const first = await startWorker(
        { from: 'term_coord', spec: 'Flaky task', agent: 'codex' },
        { runtime }
      )
      expect(isStartReceipt(first)).toBe(true)
      if (!isStartReceipt(first)) {
        return
      }
      const firstDispatch = db.dispatches.getDispatchContextById(first.dispatchId)!
      db.workerReports.settleWorkerReport({
        taskId: firstDispatch.task_id,
        dispatchId: first.dispatchId,
        outcome: 'failed',
        result: 'Failed first try'
      })

      const retry = await startWorker(
        {
          from: 'term_coord',
          task: firstDispatch.task_id,
          retryOf: first.dispatchId,
          agent: 'codex'
        },
        { runtime }
      )
      expect(isStartReceipt(retry)).toBe(true)
      if (!isStartReceipt(retry)) {
        return
      }
      expect(retry).toMatchObject({ state: 'ready', keepOpenByDefault: true })
      db.workerReports.settleWorkerReport({
        taskId: firstDispatch.task_id,
        dispatchId: retry.dispatchId,
        outcome: 'succeeded',
        result: 'Passed on retry'
      })
      expect(
        db.workerTerminals.getWorkerTerminalResourceByOwner(retry.dispatchId)?.auto_release_at
      ).toBeNull()
    } finally {
      db.close()
    }
  })

  it('scopes shared bot Home Chat inheritance to active runs only and leaves non-automation starts unchanged', async () => {
    const { db, runtime } = createWorkerReleaseFixture()
    try {
      const bot = makeTestBot({ id: 'bot-1', chatSessionId: HOME_SESSION })
      botOfSessionMock.mockImplementation((_bots, sessionId) =>
        sessionId === HOME_SESSION ? bot : null
      )
      vi.spyOn(runtime.parts.commands.automations, 'list').mockReturnValue([
        makeAutomation({
          id: 'auto-home',
          keepWorkersOpen: true,
          bot: { botId: 'bot-1', runsIn: 'chat', resultsTo: 'chat' }
        })
      ])
      const runsSpy = vi.spyOn(runtime.parts.commands.automations, 'listRuns').mockReturnValue([
        makeRun({
          id: 'run-home-active',
          automationId: 'auto-home',
          status: 'dispatched',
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

      const duringRun = await startWorker(
        { from: HOME_ADDRESS, spec: 'During active Home Chat run', agent: 'codex' },
        { runtime, orchestrationCaller: caller }
      )
      expect(isStartReceipt(duringRun)).toBe(true)
      expect(duringRun).toMatchObject({ state: 'ready', keepOpenByDefault: true })
      if (isStartReceipt(duringRun)) {
        const dispatch = db.dispatches.getDispatchContextById(duringRun.dispatchId)!
        db.workerReports.settleWorkerReport({
          taskId: dispatch.task_id,
          dispatchId: duringRun.dispatchId,
          outcome: 'succeeded',
          result: 'Done'
        })
      }

      // Once the Home Chat automation run finishes, manual chats in Home Chat do not inherit keepWorkersOpen.
      runsSpy.mockReturnValue([
        makeRun({
          id: 'run-home-active',
          automationId: 'auto-home',
          status: 'completed',
          sessionKind: 'chat',
          chatSessionId: HOME_SESSION
        })
      ])
      const afterRun = await startWorker(
        { from: HOME_ADDRESS, spec: 'Manual chat after run completed', agent: 'codex' },
        { runtime, orchestrationCaller: caller }
      )
      expect(isStartReceipt(afterRun)).toBe(true)
      expect(afterRun).toMatchObject({ state: 'ready', keepOpenByDefault: false })
      if (isStartReceipt(afterRun)) {
        const dispatch = db.dispatches.getDispatchContextById(afterRun.dispatchId)!
        db.workerReports.settleWorkerReport({
          taskId: dispatch.task_id,
          dispatchId: afterRun.dispatchId,
          outcome: 'succeeded',
          result: 'Done'
        })
      }

      // Worker started completely outside any automation keeps existing auto-release behavior.
      const outside = await startWorker(
        { from: 'term_coord', spec: 'Ordinary coordinator task', agent: 'codex' },
        { runtime }
      )
      expect(outside).toMatchObject({ state: 'ready', keepOpenByDefault: false })
    } finally {
      db.close()
    }
  })

  it('propagates keepWorkersOpen to remote-owned workers via coordinatorKeepOpenByDefault and nested helpers', () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const lookup: AutomationKeepWorkersOpenLookup = {
        keepWorkersOpenForAutomation: (id) => id === 'auto-keep',
        automationIdsForCreator: ({ orcaSessionId }) =>
          orcaSessionId === BOT_SESSION ? ['auto-keep'] : []
      }

      expect(
        coordinatorKeepOpenByDefault(
          db,
          'current',
          { orcaSessionId: BOT_SESSION, paneKey: null, creatorDispatchId: null },
          () => true,
          { automationKeepWorkersOpen: lookup }
        )
      ).toBe(true)

      expect(
        coordinatorKeepOpenByDefault(
          db,
          'new-child',
          { orcaSessionId: BOT_SESSION, paneKey: null, creatorDispatchId: null },
          () => true,
          { automationKeepWorkersOpen: lookup, keepOpen: false }
        )
      ).toBe(false)

      const run = db.runs.createRun({
        objective: 'Nested helper test',
        coordinatorHandle: BOT_ADDRESS,
        coordinatorPaneKey: null,
        coordinatorOrcaSessionId: BOT_SESSION
      })
      const parentTask = db.tasks.createTask({ spec: 'Parent', runId: run.id })
      const parentDispatch = db.dispatches.createDispatchContext({
        taskId: parentTask.id,
        assigneeHandle: 'term_parent',
        creator: { kind: 'terminal', handle: BOT_ADDRESS, orcaSessionId: BOT_SESSION },
        maxDepth: 4
      })
      const childTask = db.tasks.createTask({ spec: 'Child', runId: run.id })
      const childDispatch = db.dispatches.createDispatchContext({
        taskId: childTask.id,
        assigneeHandle: 'term_child',
        creator: { kind: 'terminal', handle: 'term_parent' },
        maxDepth: 4
      })
      expect(childDispatch.creator_dispatch_id).toBe(parentDispatch.id)

      expect(
        workerKeepOpenByDefault(db, 'current', childDispatch.id, () => true, {
          automationKeepWorkersOpen: lookup
        })
      ).toBe(true)
    } finally {
      db.close()
    }
  })

  it('propagates keepWorkersOpen for handledInTurn connector automations only while that executing turn runs', async () => {
    const { db, runtime } = createWorkerReleaseFixture()
    try {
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
              id: 'ev-1',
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
        sequence: 1,
        body: { kind: 'turn', turnId: 'turn-1', status: 'running' }
      }
      publishedWorkMock.mockReturnValue({
        working: true,
        activeTurn: { item: turnItem, turnId: 'turn-1' },
        activeTurnAutomationIds: ['auto-in-turn'],
        activeTurnOpener: {
          itemId: 'msg-1',
          sequence: 0,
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
          sequence: 2,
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
        sequence: 1,
        body: { kind: 'turn', turnId: 'turn-a', status: 'running' }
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
})
