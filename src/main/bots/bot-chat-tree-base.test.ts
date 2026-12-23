import { expect, it } from 'vitest'
import { agentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import type { Automation } from '../../shared/automations/automation-definition'
import type { AutomationRun } from '../../shared/automations/history/automation-run'
import type { OrchestrationSessionWorker } from '../../shared/orchestration-session-workers'
import { OWNER_ACTS_FOR } from '../../shared/bots/bot-acts-for'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import {
  botChatBaseChat,
  botChatInputsKey,
  buildBotChatBase,
  comparableBotChatBase,
  type BotChatInputs
} from './bot-chat-tree-base'
import { makeTestBot } from './bot.test-fixture'
import { readBotActivity } from './bot-activity-host'
import { botChatOriginFacts, recordedAutomationChatNames } from './bot-chat-automation-origin'

function makeRun(
  id: string,
  session: Partial<Pick<AutomationRun, 'chatSessionId' | 'terminalPaneKey'>> = {}
): AutomationRun {
  return {
    id,
    automationId: 'auto-1',
    title: 'Run',
    scheduledFor: 1_000,
    status: 'skipped_precheck',
    trigger: 'scheduled',
    workspaceId: null,
    sessionKind: 'chat',
    chatSessionId: null,
    terminalSessionId: null,
    terminalPaneKey: null,
    terminalPtyId: null,
    outputSnapshot: null,
    precheckResult: null,
    usage: null,
    error: null,
    startedAt: 1_000,
    dispatchedAt: null,
    createdAt: 1_000,
    ...session
  }
}

it('keys a bot chat base on the runs that have a chat or a pane, and on no other run', () => {
  const bot = makeTestBot({ id: 'bot-1' })
  const keyOf = (runs: AutomationRun[]): string => {
    const inputs: BotChatInputs = {
      bot,
      workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
      links: [],
      automationById: new Map(),
      runs
    }
    return botChatInputsKey(inputs)
  }
  const skipped = [makeRun('run-skip-1'), makeRun('run-skip-2')]

  expect(keyOf(skipped)).toBe(keyOf([]))
  expect(keyOf([...skipped, makeRun('run-chat-1', { chatSessionId: 'session-1' })])).not.toBe(
    keyOf([])
  )
  expect(keyOf([...skipped, makeRun('run-pane-1', { terminalPaneKey: 'tab-1:leaf-1' })])).not.toBe(
    keyOf([])
  )
  // A skipped run that later gets a chat must rebuild the base.
  expect(keyOf([makeRun('run-skip-1', { chatSessionId: 'session-1' })])).not.toBe(keyOf(skipped))
})

it("keeps a run's own chat an automation chat after its run leaves the saved history", async () => {
  const bot = makeTestBot({ id: 'bot-1' })
  const workspaceId = folderWorkspaceKey(bot.folderWorkspaceId)
  const runChat = testOrcaSessionId('hourly-run-chat')
  const closedRunChat = testOrcaSessionId('closed-run-chat')
  const deletedRunChat = testOrcaSessionId('once-run-chat')
  const sideChat = testOrcaSessionId('side-chat')
  const db = new OrchestrationDb(':memory:')
  try {
    for (const chat of [runChat, closedRunChat]) {
      db.recordBotConversationActsFor(chat, {
        actsFor: [...OWNER_ACTS_FOR],
        automationId: 'hourly'
      })
    }
    // A once automation is deleted, with its runs, as soon as its run finishes.
    db.recordBotConversationActsFor(deletedRunChat, {
      actsFor: [...OWNER_ACTS_FOR],
      automationId: 'once'
    })
    db.recordBotConversationActsFor(sideChat, { actsFor: [...OWNER_ACTS_FOR] })
    const titles = {
      [runChat]: '9am digest',
      [closedRunChat]: '8am digest',
      [deletedRunChat]: 'Check the deploy',
      [sideChat]: 'Side'
    }
    const records = [runChat, closedRunChat, deletedRunChat, sideChat].map((sessionId) => {
      const record = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId }))
      return agentSessionConversationView({
        ...record,
        conversationName: titles[sessionId],
        lastTurn: { prompt: 'Go', reply: 'Done', at: 5_000, state: 'settled' },
        location: { ...record.location, workspaceId }
      })
    })
    const store = {
      getRecord: (id: string) => records.find((record) => record.sessionId === id) ?? null,
      listRecords: () => records,
      isSessionTabRetired: (id: string) => id === closedRunChat
    }
    const ctx = { db, backgroundRuns: { botOfLook: () => null, botOfTidyUp: () => null } }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the base reads only an automation's id and name.
    const hourly = { id: 'hourly', name: 'Hourly digest' } as Automation
    // No saved run names any of these chats: pruning dropped the hourly run, deleting dropped the once run.
    const inputs: BotChatInputs = {
      bot,
      workspaceId,
      links: [],
      automationById: new Map([['hourly', hourly]]),
      runs: []
    }
    const base = buildBotChatBase(ctx, store, inputs, records)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above, and whether it runs once.
    const wait = { id: 'once', name: 'Wait', once: {} } as Automation
    // Only its saved run names a wait's chat, so a base kept from before the wait equals a new one.
    const withWait = buildBotChatBase(
      ctx,
      store,
      { ...inputs, automationById: new Map([...inputs.automationById, ['once', wait]]) },
      records
    )
    expect(withWait.inputsKey).toBe(base.inputsKey)
    expect(comparableBotChatBase(withWait)).toBe(comparableBotChatBase(base))
    const expected = [
      ['automation', 'Hourly digest', 'hourly'],
      ['automation', 'Hourly digest', 'hourly'],
      ['automation', null, 'once'],
      ['side', null, null]
    ]
    expect(
      records.map((record) => {
        const chat = base.chats.get(record.sessionId)
        return [chat?.origin, chat?.originLabel ?? null, chat?.foldableRunOf ?? null]
      })
    ).toEqual(expected)
    // A chat the index adds or refreshes by itself reads the same.
    expect(
      records.map((record) => {
        const chat = botChatBaseChat(ctx, store, bot, record, base)
        return [chat?.origin, chat?.originLabel ?? null, chat?.foldableRunOf ?? null]
      })
    ).toEqual(expected)

    // Activity credits each open chat's work as the chats tree names the chat, with or without its tab;
    // it reads no closed run chat, so past runs never grow the read.
    const activity = await readBotActivity(
      {
        bots: () => [bot],
        externalConversations: () => [],
        chatTabs: async () =>
          [deletedRunChat, sideChat].map((id) => ({ sessionId: id, title: titles[id] })),
        statusRows: () => [],
        automations: () => [],
        automationRuns: () => new Map(),
        // A settled worker for each chat Activity reads workers for.
        recordedWorkers: async ({ orcaSessionIds }) =>
          orcaSessionIds.map((chatId) => ({
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a settled worker's row reads only these fields.
            worker: {
              dispatchId: `dispatch-${chatId}`,
              title: titles[chatId],
              state: 'completed',
              paneKey: null,
              worktreeId: null,
              startedAt: 1
            } as OrchestrationSessionWorker,
            creatorSessionId: chatId,
            creatorPaneKey: null
          })),
        automationChats: (read) => recordedAutomationChatNames({ base: () => base }, read)
      },
      bot.id
    )
    expect(
      activity.completed
        .flatMap((row) => (row.kind === 'worker' ? [[row.title, row.origin]] : []))
        .sort()
    ).toEqual([
      ['9am digest', { kind: 'automation', name: 'Hourly digest' }],
      ['Check the deploy', { kind: 'automation', name: 'Check the deploy' }],
      ['Side', { kind: 'session', label: 'Side' }]
    ])
  } finally {
    db.close()
  }
})

it('lets a run fold only once it ended without failing and with nobody writing in it', () => {
  const foldsAs = (record: Parameters<typeof botChatOriginFacts>[1]) =>
    botChatOriginFacts({ origin: 'automation', automationId: 'hourly' }, record).foldableRunOf
  const settled = { state: 'settled', at: 1 } as const

  expect(foldsAs({ lastTurn: { ...settled, outcome: 'success' } })).toBe('hourly')
  expect(foldsAs({ lastTurn: settled })).toBe('hourly')
  expect(foldsAs({ lastTurn: { ...settled, outcome: 'failure' } })).toBeUndefined()
  expect(foldsAs({ lastTurn: { ...settled, outcome: 'interruption' } })).toBeUndefined()
  expect(foldsAs({ lastTurn: { state: 'open', at: 1 } })).toBeUndefined()
  expect(foldsAs({})).toBeUndefined()
  expect(foldsAs({ lastTurn: settled, botContextKeys: { personTurns: '1' } })).toBeUndefined()
})
