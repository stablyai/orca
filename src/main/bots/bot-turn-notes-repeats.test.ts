// End-to-end checks for the two turn-note repeat fixes:
// 1. Worker-report turns do not advance the unanswered-question 5-turn counter (person turns do).
// 2. Idle-item notes persist across a simulated Orca restart in botContextKeys.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { OWNER_ACTS_FOR } from '../../shared/bots/bot-acts-for'
import { agentSessionMessagePayload } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestOperationId
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { writeStructuredAgentSessionOrcaNote } from '../native-chat/agent-session-wire/structured-agent-session-orca-note'
import { subscribeTurnContextFeeds } from '../runtime/agent-session/installation/structured-agent-session-turn-context-feeds'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { readBotActiveWork } from './bot-active-work-read'
import { localBotHomeFilesystem } from './bot-home'
import { botItemViewsFromRows } from './bot-item-views'
import { BotItemLinkJoin } from './bot-items-link-join'
import type { BotItemRecord } from './bot-items-schema'
import { BotItemsStore } from './bot-items-store'
import { botSessionInstructions } from './bot-session-instructions'
import { createBotTurnAudience } from './bot-turn-audience'
import { createBotTurnContext } from './bot-turn-context'
import { createBotTurnNotes } from './bot-turn-notes'
import { unansweredQuestionNoteText } from './bot-unanswered-question-note'

const HOME_ID = 'pip-home'
const BOT_ID = 'bot-pip'
const BOT_ACTOR = { kind: 'bot' as const, botId: BOT_ID, chatId: SESSION }

let rig: QueuedMessageTestRig | undefined
let db: OrchestrationDb | undefined
let items: BotItemsStore | undefined

afterEach(async () => {
  await rig?.dispose()
  rig = undefined
  items?.dispose()
  items = undefined
  db?.close()
  db = undefined
})

const sentText = (message: AgentJournalMessageItem): string =>
  message.blocks.map((block) => (block.type === 'text' ? block.text : '')).join('\n')

const personMsg = (text: string): AgentJournalMessageItem => ({
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text }]
})

const workerReportMsg = (text: string): AgentJournalMessageItem => ({
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text }],
  from: {
    kind: 'agent',
    senders: [
      {
        party: { address: 'worker-1', terminalHandle: null, orcaSessionId: null },
        name: 'Worker'
      }
    ],
    orchestration: null
  }
})

async function setupWiredChat() {
  const bot = {
    id: BOT_ID,
    name: 'Pip',
    agent: 'claude' as const,
    folderWorkspaceId: HOME_ID,
    chatSessionId: SESSION,
    shares: []
  }
  let homeDir = ''
  let turnSeq = 0
  let now = HOST_TEST_NOW
  const location = {
    ...HOST_TEST_LOCATION,
    workspaceId: folderWorkspaceKey(HOME_ID),
    workspaceKind: 'folder' as const
  }

  const makeTurnContext = () => {
    const join = new BotItemLinkJoin(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only getOrchestrationDb is read when joining empty links.
      { getOrchestrationDb: () => db! } as never,
      () => ({ pr: {}, issue: {} }),
      () => []
    )
    const runtime = () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readBotActiveWork reads only botItems and botWork.
      ({
        botItems: {
          store: () => ({
            list: async (query: Parameters<BotItemsStore['list']>[0]) => items!.list(query)
          }),
          views: async (records: BotItemRecord[]) =>
            botItemViewsFromRows(
              {
                join,
                bots: () => [],
                owningChat: (item) => ({
                  id: item.chatId,
                  kind: item.source.kind,
                  title: item.source.title
                })
              },
              records,
              items!.viewRows(records.map((r) => r.uid)),
              false
            )
        },
        botWork: { listActive: async () => [] }
      }) as never
    const notes = createBotTurnNotes({
      audience: createBotTurnAudience({
        getOrchestrationDb: () => db!,
        getExistingOrchestrationDb: () => db!,
        listAutomationRuns: () => [],
        showAutomation: () => {
          throw new Error('none')
        },
        lookAround: { botOfLook: () => null, botOfTidyUp: () => null }
      }),
      agent: () => 'claude',
      recentChats: async () => null,
      activeWork: (botId, scope, turn) => readBotActiveWork(runtime(), botId, scope, turn),
      bot: () => bot,
      routeIdleItems: () => (chatId) => chatId
    })
    return createBotTurnContext(
      localBotHomeFilesystem,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      notes.recentChats,
      notes.turnNote
    )
  }

  let turnContext!: ReturnType<typeof createBotTurnContext>

  const launchedOnAcquire = async () => {
    if (!homeDir) {
      return
    }
    const record = rig?.store.getRecord(SESSION)
    await botSessionInstructions(
      turnContext,
      [bot],
      record
        ? { ...record, instructionsEachStart: false }
        : {
            sessionId: SESSION,
            provider: 'claude',
            location,
            providerHandleChain: [],
            instructionsEachStart: false
          },
      homeDir
    )
  }

  const wiredTurnContext = {
    plan: (...args: Parameters<typeof turnContext.plan>) => turnContext.plan(...args),
    launchUpdate: (...args: Parameters<NonNullable<typeof turnContext.launchUpdate>>) =>
      turnContext.launchUpdate?.(...args) ?? Promise.resolve(null),
    launchedInstructions: (id: string) => turnContext.launchedInstructions?.(id) ?? null,
    compacted: (id: string) => turnContext.compacted?.(id),
    compactionGeneration: (id: string) => turnContext.compactionGeneration?.(id) ?? 0,
    handedOver: (id: string, msg: AgentJournalMessageItem) => turnContext.handedOver?.(id, msg),
    turnEnded: (...args: Parameters<NonNullable<typeof turnContext.turnEnded>>) =>
      turnContext.turnEnded?.(...args),
    turnReplied: (...args: Parameters<NonNullable<typeof turnContext.turnReplied>>) =>
      turnContext.turnReplied?.(...args)
  }

  const wireFeeds = () =>
    subscribeTurnContextFeeds(
      rig!.host,
      wiredTurnContext,
      (sessionId, clientMessageId, body) =>
        writeStructuredAgentSessionOrcaNote(rig!.host, sessionId, clientMessageId, body),
      (sessionId, keys) =>
        void rig!.store.updateRecord(sessionId, { kind: 'bot-context-keys', keys }).catch(() => {})
    )

  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    linksOnOpen: true,
    now: () => now,
    location,
    attach: { providerHandle: undefined },
    beforeAttach: (_host, root) => {
      homeDir = join(root, 'pip-home')
      mkdirSync(homeDir, { recursive: true })
      writeFileSync(join(homeDir, 'SOUL.md'), '# Pip\n')
      writeFileSync(join(homeDir, 'MEMORY.md'), '# Memory\n')
      db = new OrchestrationDb(join(root, 'orchestration.db'))
      db.recordBotConversationActsFor(SESSION, { actsFor: [...OWNER_ACTS_FOR] })
      items = BotItemsStore.open(join(root, 'bot-items.sqlite'))
      turnContext = makeTurnContext()
    },
    hostDeps: { turnContext: wiredTurnContext },
    wrapAdapter: (scripted) => ({
      ...scripted,
      acquire: async (input) => {
        await launchedOnAcquire()
        return scripted.acquire(input)
      }
    })
  })
  wireFeeds()

  const sendAndComplete = async (
    body: AgentJournalMessageItem,
    { internal = false }: { internal?: boolean } = {}
  ): Promise<string> => {
    const beforeDispatches = rig!.dispatch.mock.calls.length
    turnSeq += 1
    now += 1_000
    const sendId = hostTestOperationId()
    const fence = rig!.store.getRecord(SESSION)!.lease.runtimeFence
    const fields = { body: agentSessionMessagePayload(body) }
    const env = rig!.envelope(fields, 'agentSession.send', sendId)
    const sent = await rig!.host.send(QUEUED_RIG_CALLER, {
      envelope: { ...env, expectedRuntimeFence: fence },
      body,
      ...(internal ? {} : { userSend: true as const })
    })
    if (!sent.ok) {
      throw new Error(`send refused: ${JSON.stringify(sent)}`)
    }
    await eventually(() => expect(rig!.dispatch.mock.calls.length).toBe(beforeDispatches + 1))
    const dispatched = rig!.dispatch.mock.calls.at(-1)?.[0]
    const turnId = `turn-${turnSeq}`
    await rig!.settleAccepted(sendId, turnId)
    rig!
      .providerEvents()
      .appendItem(
        { provider: 'claude', sessionId: THREAD, uuid: `${turnId}-open` },
        { kind: 'turn', turnId, state: 'running', userItemId: `orca:${sendId}` },
        { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    rig!
      .providerEvents()
      .appendItem(
        { provider: 'claude', sessionId: THREAD, uuid: `${turnId}-reply` },
        { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Done.' }] },
        { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    rig!.providerEvents().appendItem(
      { provider: 'claude', sessionId: THREAD, uuid: `${turnId}-open` },
      {
        kind: 'turn',
        turnId,
        state: 'completed',
        outcome: 'success',
        userItemId: `orca:${sendId}`
      },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    rig!.providerEvents().publish()
    await rig!.host.flushStreamedEvents(SESSION)
    return dispatched ? sentText(dispatched.body) : ''
  }

  const restartOrca = async () => {
    await rig!.crashRestartHostFromDisk()
    turnContext = makeTurnContext()
    wireFeeds()
  }

  return { sendAndComplete, restartOrca }
}

it('does not advance the unanswered-question counter on worker-report turns, and fires on the 5th person turn', async () => {
  const chat = await setupWiredChat()
  expect(await chat.sendAndComplete(personMsg('Person 1'))).not.toContain(
    unansweredQuestionNoteText()
  )
  // Six worker reports must neither fire the note nor advance the person-turn count.
  for (let i = 1; i <= 6; i += 1) {
    expect(
      await chat.sendAndComplete(workerReportMsg(`Worker report ${i}`), { internal: true })
    ).not.toContain(unansweredQuestionNoteText())
  }
  for (let i = 2; i <= 4; i += 1) {
    expect(await chat.sendAndComplete(personMsg(`Person ${i}`))).not.toContain(
      unansweredQuestionNoteText()
    )
  }
  expect(await chat.sendAndComplete(personMsg('Person 5'))).toContain(unansweredQuestionNoteText())
  expect(await chat.sendAndComplete(personMsg('Person 6'))).not.toContain(
    unansweredQuestionNoteText()
  )
})

it('keeps the idle-item note deduplicated across a comment and an Orca restart', async () => {
  const chat = await setupWiredChat()
  const startedAt = 1_700_000_000_000
  const { uid } = items!.add(
    {
      ownerBotId: BOT_ID,
      chatId: SESSION,
      source: { kind: 'home', title: null },
      title: 'Fix flaky deploy',
      status: 'planned',
      links: []
    },
    BOT_ACTOR,
    startedAt
  )
  items!.set(uid, { status: 'working' }, BOT_ACTOR, startedAt + 30_000)

  expect(await chat.sendAndComplete(personMsg('Any update?'))).toContain('Item 1 is In progress')
  expect(
    await chat.sendAndComplete(workerReportMsg('Unrelated report'), { internal: true })
  ).not.toContain('Item 1 is In progress')

  items!.comment(uid, 'Still investigating', BOT_ACTOR, [], startedAt + 60_000)
  await chat.restartOrca()
  expect(
    await chat.sendAndComplete(workerReportMsg('After restart report'), { internal: true })
  ).not.toContain('Item 1 is In progress')

  // A clock correction must not hide a later transition back into work.
  items!.set(uid, { status: 'planned' }, BOT_ACTOR, startedAt + 10_000)
  items!.set(uid, { status: 'working' }, BOT_ACTOR, startedAt + 20_000)
  await chat.restartOrca()
  expect(await chat.sendAndComplete(personMsg('Any news?'))).toContain('Item 1 is In progress')
})

it('preserves the unanswered-question person-turn count across an Orca restart and fires on the 5th person turn', async () => {
  const chat = await setupWiredChat()
  for (let i = 1; i <= 4; i += 1) {
    expect(await chat.sendAndComplete(personMsg(`Person ${i}`))).not.toContain(
      unansweredQuestionNoteText()
    )
  }

  // The restart is a crash, which may lose a count not saved yet.
  await eventually(() =>
    expect(rig!.store.getRecord(SESSION)?.botContextKeys?.personTurns).toBe('4')
  )
  await chat.restartOrca()

  // Mail after restart must not count toward the 5-turn cadence.
  expect(
    await chat.sendAndComplete(workerReportMsg('Mail after restart'), { internal: true })
  ).not.toContain(unansweredQuestionNoteText())

  expect(await chat.sendAndComplete(personMsg('Person 5'))).toContain(unansweredQuestionNoteText())
  for (let i = 6; i <= 8; i += 1) {
    expect(await chat.sendAndComplete(personMsg(`Person ${i}`))).not.toContain(
      unansweredQuestionNoteText()
    )
  }
})
