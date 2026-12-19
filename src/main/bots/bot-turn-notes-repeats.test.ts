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
import { claudeCompactionRow } from '../claude/structured/journal/claude-journal-compactions'
import { subscribeTurnContextFeeds } from '../runtime/agent-session/installation/structured-agent-session-turn-context-feeds'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { readBotActiveWork } from './bot-active-work-read'
import { localBotHomeFilesystem } from './bot-home'
import { botItemViewsFromRows } from './bot-item-views'
import { BotItemLinkJoin } from './bot-items-link-join'
import type { BotItemRecord } from './bot-items-schema'
import { BotItemsStore } from './bot-items-store'
import { botRecentChatsSection, type BotRecentChat } from './bot-recent-chats'
import { botSessionInstructions } from './bot-session-instructions'
import { createBotTurnAudience } from './bot-turn-audience'
import { createBotTurnContext } from './bot-turn-context'
import { createBotTurnNotes } from './bot-turn-notes'
import { BOT_UNANSWERED_QUESTION_NOTE } from './bot-unanswered-question-note'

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
  let otherChats: BotRecentChat[] = []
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
      recentChats: async (_botId, _sessionId, sessionAgent) =>
        botRecentChatsSection(bot.name, otherChats, now, sessionAgent),
      activeWork: (botId, scope, sessionAgent) =>
        readBotActiveWork(runtime(), botId, scope, sessionAgent),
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

  const emitCompaction = async () => {
    rig!.providerEvents().appendItem(
      { provider: 'claude', sessionId: THREAD, uuid: `compact-${++turnSeq}` },
      claudeCompactionRow({
        type: 'system',
        subtype: 'compact_boundary',
        compact_metadata: { pre_tokens: 180_000, post_tokens: 40_000 }
      }),
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE, lifecycle: true }
    )
    rig!.providerEvents().publish()
    await rig!.host.flushStreamedEvents(SESSION)
    await eventually(() => expect(rig!.store.getRecord(SESSION)?.botContextKeys).toBeUndefined())
  }

  return {
    sendAndComplete,
    restartOrca,
    emitCompaction,
    setOtherChats: (next: BotRecentChat[]) => {
      otherChats = next
    },
    now: () => now
  }
}

it('does not advance the unanswered-question counter on worker-report turns, and fires on the 5th person turn', async () => {
  const chat = await setupWiredChat()
  expect(await chat.sendAndComplete(personMsg('Person 1'))).not.toContain(
    BOT_UNANSWERED_QUESTION_NOTE
  )
  // Six worker reports must neither fire the note nor advance the person-turn count.
  for (let i = 1; i <= 6; i += 1) {
    expect(
      await chat.sendAndComplete(workerReportMsg(`Worker report ${i}`), { internal: true })
    ).not.toContain(BOT_UNANSWERED_QUESTION_NOTE)
  }
  for (let i = 2; i <= 4; i += 1) {
    expect(await chat.sendAndComplete(personMsg(`Person ${i}`))).not.toContain(
      BOT_UNANSWERED_QUESTION_NOTE
    )
  }
  expect(await chat.sendAndComplete(personMsg('Person 5'))).toContain(BOT_UNANSWERED_QUESTION_NOTE)
  expect(await chat.sendAndComplete(personMsg('Person 6'))).not.toContain(
    BOT_UNANSWERED_QUESTION_NOTE
  )
})

it('persists the idle-item note across a simulated Orca restart without repeating', async () => {
  const chat = await setupWiredChat()
  items!.add(
    {
      ownerBotId: BOT_ID,
      chatId: SESSION,
      source: { kind: 'home', title: null },
      title: 'Fix flaky deploy',
      status: 'working',
      links: []
    },
    BOT_ACTOR,
    chat.now()
  )

  expect(await chat.sendAndComplete(personMsg('Any update?'))).toContain('Item 1 is In progress')
  expect(
    await chat.sendAndComplete(workerReportMsg('Unrelated report'), { internal: true })
  ).not.toContain('Item 1 is In progress')

  await chat.restartOrca()
  expect(
    await chat.sendAndComplete(workerReportMsg('After restart report'), { internal: true })
  ).not.toContain('Item 1 is In progress')
})

it('preserves the unanswered-question person-turn count across an Orca restart and fires on the 5th person turn', async () => {
  const chat = await setupWiredChat()
  for (let i = 1; i <= 4; i += 1) {
    expect(await chat.sendAndComplete(personMsg(`Person ${i}`))).not.toContain(
      BOT_UNANSWERED_QUESTION_NOTE
    )
  }

  await chat.restartOrca()

  // Mail after restart must not count toward the 5-turn cadence.
  expect(
    await chat.sendAndComplete(workerReportMsg('Mail after restart'), { internal: true })
  ).not.toContain(BOT_UNANSWERED_QUESTION_NOTE)

  expect(await chat.sendAndComplete(personMsg('Person 5'))).toContain(BOT_UNANSWERED_QUESTION_NOTE)
  for (let i = 6; i <= 8; i += 1) {
    expect(await chat.sendAndComplete(personMsg(`Person ${i}`))).not.toContain(
      BOT_UNANSWERED_QUESTION_NOTE
    )
  }
})

it('deduplicates other chats and live work independently across edits, emptying, compaction, and restart', async () => {
  const chat = await setupWiredChat()
  const otherChat = (lastSaid: string): BotRecentChat => ({
    id: 'side-chat',
    title: 'Release triage',
    lastActivityAt: chat.now(),
    lastSaid,
    workers: [],
    self: false
  })
  chat.setOtherChats([otherChat('Checked staging')])
  const { uid } = items!.add(
    {
      ownerBotId: BOT_ID,
      chatId: SESSION,
      source: { kind: 'home', title: null },
      title: 'Fix deploy script',
      status: 'working',
      links: []
    },
    BOT_ACTOR,
    chat.now()
  )

  // Turn 1 sends both sections.
  const first = await chat.sendAndComplete(personMsg('Status?'))
  expect(first).toContain('your other chats active in the last 48 h')
  expect(first).toContain('your live work now')

  // Changing only other chats must NOT resend unchanged live work.
  chat.setOtherChats([otherChat('Staging is green')])
  const afterChatEdit = await chat.sendAndComplete(personMsg('Anything new?'))
  expect(afterChatEdit).toContain('your other chats active in the last 48 h')
  expect(afterChatEdit).toContain('Staging is green')
  expect(afterChatEdit).not.toContain('your live work now')

  // Changing only live work must NOT resend unchanged other chats.
  const { uid: secondUid } = items!.add(
    {
      ownerBotId: BOT_ID,
      chatId: SESSION,
      source: { kind: 'home', title: null },
      title: 'Audit alerts',
      status: 'working',
      links: []
    },
    BOT_ACTOR,
    chat.now()
  )
  const afterWorkEdit = await chat.sendAndComplete(personMsg('Now?'))
  expect(afterWorkEdit).not.toContain('your other chats active in the last 48 h')
  expect(afterWorkEdit).toContain('your live work now')
  expect(afterWorkEdit).toContain('Audit alerts')

  // Emptying live work sends "no live work now" once, then stays silent.
  items!.close(uid, 'done', 'Done', BOT_ACTOR, undefined, chat.now())
  items!.close(secondUid, 'done', 'Done', BOT_ACTOR, undefined, chat.now())
  const emptied = await chat.sendAndComplete(personMsg('All clear?'))
  expect(emptied).toContain('you have no live work now')
  expect(emptied).not.toContain('your other chats active in the last 48 h')
  const stillEmpty = await chat.sendAndComplete(personMsg('Still clear?'))
  expect(stillEmpty).not.toContain('you have no live work now')
  expect(stillEmpty).not.toContain('your other chats active in the last 48 h')

  // Add live work again, then compact: each present section resends once.
  items!.add(
    {
      ownerBotId: BOT_ID,
      chatId: SESSION,
      source: { kind: 'home', title: null },
      title: 'Follow up logs',
      status: 'working',
      links: []
    },
    BOT_ACTOR,
    chat.now()
  )
  expect(await chat.sendAndComplete(personMsg('New item'))).toContain('Follow up logs')
  await chat.emitCompaction()
  const afterCompaction = await chat.sendAndComplete(personMsg('After compact'))
  expect(afterCompaction).toContain('your other chats active in the last 48 h')
  expect(afterCompaction).toContain('your live work now')
  const steady = await chat.sendAndComplete(personMsg('Steady'))
  expect(steady).not.toContain('your other chats active in the last 48 h')
  expect(steady).not.toContain('your live work now')

  // Across simulated Orca restart, neither section resends when unchanged.
  await chat.restartOrca()
  const afterRestart = await chat.sendAndComplete(personMsg('After restart'))
  expect(afterRestart).not.toContain('your other chats active in the last 48 h')
  expect(afterRestart).not.toContain('your live work now')
})

it('gates Needs you notes to owner turns, persists across restart, and re-sends once after compaction', async () => {
  const chat = await setupWiredChat()
  const { uid } = items!.add(
    {
      ownerBotId: BOT_ID,
      chatId: SESSION,
      source: { kind: 'home', title: null },
      title: 'Approve migration',
      status: 'working',
      links: []
    },
    BOT_ACTOR,
    chat.now()
  )
  items!.set(
    uid,
    {
      expectedVersion: items!.get(uid)!.version,
      status: 'needs_you',
      comment: 'Need your sign-off',
      decisions: [{ question: 'Run migration tonight?' }]
    },
    BOT_ACTOR,
    chat.now()
  )

  // Worker mail and automation-run origin must NOT carry the owner Needs you note.
  expect(
    await chat.sendAndComplete(workerReportMsg('Worker finished'), { internal: true })
  ).not.toContain('your items in Needs you from this chat')
  const autoOriginMsg: AgentJournalMessageItem = {
    ...personMsg('Scheduled check'),
    origin: 'automation-run'
  }
  expect(await chat.sendAndComplete(autoOriginMsg, { internal: true })).not.toContain(
    'your items in Needs you from this chat'
  )

  // Owner turn gets it once, then not on the next turn.
  const firstOwner = await chat.sendAndComplete(personMsg('Checking in'))
  expect(firstOwner).toContain('your items in Needs you from this chat')
  expect(firstOwner).toContain('Approve migration')
  expect(await chat.sendAndComplete(personMsg('Anything else?'))).not.toContain(
    'your items in Needs you from this chat'
  )

  // Persists across simulated Orca restart without repeating.
  await chat.restartOrca()
  expect(await chat.sendAndComplete(personMsg('Back after restart'))).not.toContain(
    'your items in Needs you from this chat'
  )

  // Compaction clears persisted + in-memory keys so it re-sends once, then stops.
  await chat.emitCompaction()
  expect(await chat.sendAndComplete(personMsg('After compaction'))).toContain(
    'your items in Needs you from this chat'
  )
  expect(await chat.sendAndComplete(personMsg('Next turn'))).not.toContain(
    'your items in Needs you from this chat'
  )
})

it('re-sends the idle-item note once after compaction, then stops repeating', async () => {
  const chat = await setupWiredChat()
  items!.add(
    {
      ownerBotId: BOT_ID,
      chatId: SESSION,
      source: { kind: 'home', title: null },
      title: 'Fix flaky deploy',
      status: 'working',
      links: []
    },
    BOT_ACTOR,
    chat.now()
  )

  expect(await chat.sendAndComplete(personMsg('Start'))).toContain('Item 1 is In progress')
  expect(await chat.sendAndComplete(personMsg('Again'))).not.toContain('Item 1 is In progress')

  await chat.emitCompaction()
  expect(await chat.sendAndComplete(personMsg('Post-compact'))).toContain('Item 1 is In progress')
  expect(await chat.sendAndComplete(personMsg('Post-compact 2'))).not.toContain(
    'Item 1 is In progress'
  )
})

it('does not advance the unanswered-question counter on automation-run origin or background memorySource turns', async () => {
  const chat = await setupWiredChat()
  for (let i = 1; i <= 4; i += 1) {
    expect(await chat.sendAndComplete(personMsg(`Person ${i}`))).not.toContain(
      BOT_UNANSWERED_QUESTION_NOTE
    )
  }

  const autoOriginMsg: AgentJournalMessageItem = {
    ...personMsg('Cron ping'),
    origin: 'automation-run'
  }
  const backgroundMsg: AgentJournalMessageItem = {
    ...personMsg('Webhook update'),
    memorySource: 'Webhook deploys'
  }
  expect(await chat.sendAndComplete(autoOriginMsg, { internal: true })).not.toContain(
    BOT_UNANSWERED_QUESTION_NOTE
  )
  expect(await chat.sendAndComplete(backgroundMsg, { internal: true })).not.toContain(
    BOT_UNANSWERED_QUESTION_NOTE
  )

  // Still fires on the 5th real person turn.
  expect(await chat.sendAndComplete(personMsg('Person 5'))).toContain(BOT_UNANSWERED_QUESTION_NOTE)
})

const addNeedsYouItem = (now: number, title: string): void => {
  const { uid } = items!.add(
    {
      ownerBotId: BOT_ID,
      chatId: SESSION,
      source: { kind: 'home', title: null },
      title,
      status: 'working',
      links: []
    },
    BOT_ACTOR,
    now
  )
  items!.set(
    uid,
    {
      expectedVersion: items!.get(uid)!.version,
      status: 'needs_you',
      comment: 'Need your sign-off',
      decisions: [{ question: 'Proceed now?' }]
    },
    BOT_ACTOR,
    now
  )
}

it('excludes connector-delivered memory events from person turns and Needs you consumption', async () => {
  const chat = await setupWiredChat()
  addNeedsYouItem(chat.now(), 'Approve release')

  const connectorMemoryEvent: AgentJournalMessageItem = {
    ...personMsg('Slack ops event'),
    origin: 'connector',
    memorySource: 'Slack #ops'
  }
  const firstEvent = await chat.sendAndComplete(connectorMemoryEvent, { internal: true })
  expect(firstEvent).not.toContain('your items in Needs you from this chat')
  expect(firstEvent).not.toContain(BOT_UNANSWERED_QUESTION_NOTE)

  // Real person turn 1 still receives the unconsumed Needs you note.
  const person1 = await chat.sendAndComplete(personMsg('Person 1'))
  expect(person1).toContain('your items in Needs you from this chat')
  expect(person1).not.toContain(BOT_UNANSWERED_QUESTION_NOTE)

  for (let i = 2; i <= 4; i += 1) {
    expect(await chat.sendAndComplete(personMsg(`Person ${i}`))).not.toContain(
      BOT_UNANSWERED_QUESTION_NOTE
    )
  }

  // Another connector memory event at count 4 must not trigger or advance the 5-turn counter.
  const lateEvent = await chat.sendAndComplete(connectorMemoryEvent, { internal: true })
  expect(lateEvent).not.toContain(BOT_UNANSWERED_QUESTION_NOTE)
  expect(lateEvent).not.toContain('your items in Needs you from this chat')

  expect(await chat.sendAndComplete(personMsg('Person 5'))).toContain(BOT_UNANSWERED_QUESTION_NOTE)
})

it('excludes host-written bot-created and took-over turns from person turns and Needs you consumption', async () => {
  const chat = await setupWiredChat()
  addNeedsYouItem(chat.now(), 'Approve handover')

  const botCreatedMsg: AgentJournalMessageItem = {
    ...personMsg('Welcome kickoff'),
    origin: 'bot-created'
  }
  const tookOverMsg: AgentJournalMessageItem = {
    ...personMsg('Workspace handover'),
    origin: 'took-over'
  }
  for (const hostMsg of [botCreatedMsg, tookOverMsg]) {
    const sent = await chat.sendAndComplete(hostMsg, { internal: true })
    expect(sent).not.toContain('your items in Needs you from this chat')
    expect(sent).not.toContain(BOT_UNANSWERED_QUESTION_NOTE)
  }

  // First real person turn still gets the unconsumed Needs you note.
  const person1 = await chat.sendAndComplete(personMsg('Person 1'))
  expect(person1).toContain('your items in Needs you from this chat')
  expect(person1).not.toContain(BOT_UNANSWERED_QUESTION_NOTE)

  for (let i = 2; i <= 4; i += 1) {
    expect(await chat.sendAndComplete(personMsg(`Person ${i}`))).not.toContain(
      BOT_UNANSWERED_QUESTION_NOTE
    )
  }

  // Neither host notice advances or triggers the 5-turn counter at count 4.
  for (const hostMsg of [botCreatedMsg, tookOverMsg]) {
    expect(await chat.sendAndComplete(hostMsg, { internal: true })).not.toContain(
      BOT_UNANSWERED_QUESTION_NOTE
    )
  }

  expect(await chat.sendAndComplete(personMsg('Person 5'))).toContain(BOT_UNANSWERED_QUESTION_NOTE)
})

it('counts interactive owner connector messages without memorySource as person turns', async () => {
  const chat = await setupWiredChat()
  addNeedsYouItem(chat.now(), 'Approve deploy')

  const ownerConnectorMsg = (text: string): AgentJournalMessageItem => ({
    ...personMsg(text),
    origin: 'connector'
  })

  const first = await chat.sendAndComplete(ownerConnectorMsg('Owner Slack 1'), { internal: true })
  expect(first).toContain('your items in Needs you from this chat')
  expect(first).not.toContain(BOT_UNANSWERED_QUESTION_NOTE)

  for (let i = 2; i <= 4; i += 1) {
    const sent = await chat.sendAndComplete(ownerConnectorMsg(`Owner Slack ${i}`), {
      internal: true
    })
    expect(sent).not.toContain('your items in Needs you from this chat')
    expect(sent).not.toContain(BOT_UNANSWERED_QUESTION_NOTE)
  }

  const fifth = await chat.sendAndComplete(ownerConnectorMsg('Owner Slack 5'), { internal: true })
  expect(fifth).toContain(BOT_UNANSWERED_QUESTION_NOTE)
  expect(fifth).not.toContain('your items in Needs you from this chat')
})
