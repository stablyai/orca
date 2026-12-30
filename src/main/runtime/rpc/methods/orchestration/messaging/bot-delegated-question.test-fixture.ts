// Shared test harness for delegated task question routing: real OrchestrationDb, real BotItemsStore,
// real BOT_ITEMS_METHODS + ORCHESTRATION_METHODS, real QuestionReconciler, and 3 local bots.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { vi } from 'vitest'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { Bot } from '#shared/bot-types'
import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { removeTreeKeepingLinkTargetsSync } from '#shared/file-write/windows-transient-lock-removal'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { makeTestBot } from '../../../../../bots/core/bot.test-fixture'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { agentSessionRecordFixture } from '../../../../../native-chat/testing/agent-session-record-test-fixture'
import {
  BOT_ITEMS_OPS,
  callBotItemsOp,
  type BotItemsRemote
} from '../../../../../bots/items/bot-items-ops'
import { BotItemsStore } from '../../../../../bots/items/bot-items-store'
import { botItemViewsFromRows } from '../../../../../bots/items/bot-item-views'
import { BotItemLinkJoin } from '../../../../../bots/items/bot-items-link-join'
import type { BotItemRecord } from '../../../../../bots/items/bot-items-schema'
import type { StructuredAgentSessionStatusState } from '../../../../../native-chat/agent-session-wire/observations/structured-agent-session-status-journal-projection'
import type { OrchestrationSessionCaller } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { QuestionReconciler } from '../../../../orchestration/mailbox/questions/question-reconciler'
import type { QuestionPartyReads } from '../../../../orchestration/mailbox/questions/question-party-facts'
import { eraseRpcMethods, isStreamingMethod, type RpcContext, type RpcMethod } from '../../../core'
import { BOT_ITEMS_METHODS } from '../../bots/items/bots-items'
import { sendBotItemMail } from '../../bots/items/items-mail'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { botQuestionNotices } from './bot-question-notices'
import { flushPendingDelegatedQuestionResolutions } from './bot-delegated-question-lifecycle'

export const ALPHA_HOME = testOrcaSessionId('00000000-0000-4000-8000-000000001001')
export const BRAVO_HOME = testOrcaSessionId('00000000-0000-4000-8000-000000001002')
export const BRAVO_SIBLING = testOrcaSessionId('00000000-0000-4000-8000-000000001003')
export const BRAVO_NEW_CHAT = testOrcaSessionId('00000000-0000-4000-8000-000000001004')
export const CHARLIE_HOME = testOrcaSessionId('00000000-0000-4000-8000-000000001005')
export const WORKER_SESSION = testOrcaSessionId('00000000-0000-4000-8000-000000001006')
export const DELTA_HOME = testOrcaSessionId('00000000-0000-4000-8000-000000001007')
export const BRAVO_HOME_CLEARED = testOrcaSessionId('00000000-0000-4000-8000-000000001008')
export const ALPHA_HOME_CLEARED = testOrcaSessionId('00000000-0000-4000-8000-000000001009')

export type DelegatedQuestionTestState = {
  journals: Record<string, AgentJournalRenderItem[]>
  closedChats: Set<string>
  queueCards: Map<string, { state: string; consumedAs: string | null }>
  sessionsOf: Record<string, string[]>
  unindexedSessions?: Set<string>
  refusedSendCardless?: Set<string>
  clearedSuccessors?: Map<string, string>
  clearedRoots?: Map<string, string>
}

export function createSessionCaller(sessionId: string): OrchestrationSessionCaller {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixed UUID test ids are Orca session ids.
  const id = sessionId as OrchestrationSessionCaller['sessionId']
  return {
    address: `orca_session_id:${sessionId}`,
    terminalHandle: null,
    paneKey: null,
    orcaSessionId: id,
    sessionId: id,
    workspaceId: 'w'
  }
}

let seq = 0
export function journalUserMessage(
  itemId: string,
  body: Record<string, unknown> = {}
): AgentJournalRenderItem {
  seq += 1
  return {
    itemId,
    revision: 0,
    sequence: seq,
    observedAt: seq,
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: itemId }], ...body }
  }
}

export function journalMailWake(
  itemId: string,
  messageId: string,
  from: string,
  mailbox = 'orca_session_id:test'
) {
  return journalUserMessage(itemId, {
    from: {
      kind: 'agent',
      senders: [
        { party: { address: from, terminalHandle: null, orcaSessionId: null }, name: null }
      ],
      orchestration: {
        message: 'mail-notice',
        mailbox,
        dispatchId: null,
        messages: [{ messageId, runId: 'run_none', from }]
      }
    }
  })
}

export function wrapBotItemsRemote(store: BotItemsStore): BotItemsRemote {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every BotItemsOp maps 1:1 to a store method.
  return Object.fromEntries(
    BOT_ITEMS_OPS.map((op) => [op, async (...args: unknown[]) => callBotItemsOp(store, op, args)])
  ) as unknown as BotItemsRemote
}

export function createDelegatedQuestionHarness(state: DelegatedQuestionTestState) {
  const dir = mkdtempSync(path.join(tmpdir(), 'dq-router-'))
  const rpcHarness = createOrchestrationRpcHarness()
  const { db, runtime } = rpcHarness.setup(false)
  // Detach the default BotItemsHost's global question-edge listener before replacing `botItems`.
  const realBotItems = runtime.parts.bots.botItems
  realBotItems.dispose()
  const itemsStore = BotItemsStore.open(path.join(dir, 'bot-items.sqlite'))
  const remoteItems = wrapBotItemsRemote(itemsStore)

  const bots: Bot[] = [
    makeTestBot({
      id: 'alpha',
      name: 'Alpha',
      folderWorkspaceId: 'ws-alpha',
      chatSessionId: ALPHA_HOME
    }),
    makeTestBot({
      id: 'bravo',
      name: 'Bravo',
      folderWorkspaceId: 'ws-bravo',
      chatSessionId: BRAVO_HOME
    }),
    makeTestBot({
      id: 'charlie',
      name: 'Charlie',
      folderWorkspaceId: 'ws-charlie',
      chatSessionId: CHARLIE_HOME
    }),
    ...(state.sessionsOf.delta
      ? [
          makeTestBot({
            id: 'delta',
            name: 'Delta',
            folderWorkspaceId: 'ws-delta',
            chatSessionId: DELTA_HOME
          })
        ]
      : [])
  ]
  const sessionRecords = new Map([
    ...bots.flatMap((bot) =>
      (state.sessionsOf[bot.id] ?? []).map(
        (sessionId) =>
          [
            sessionId,
            agentSessionRecordFixture({
              sessionId,
              location: { workspaceId: folderWorkspaceKey(bot.folderWorkspaceId) }
            })
          ] as const
      )
    ),
    [
      WORKER_SESSION,
      agentSessionRecordFixture({
        sessionId: WORKER_SESSION,
        location: { workspaceId: folderWorkspaceKey('ws-project') }
      })
    ] as const
  ])
  const usageLimitContinue = new Map<string, { state: string }>()
  setStructuredAgentSessionHost(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: itemsWriter and write-methods read only deps.store and readStatusSummary.
    {
      deps: {
        store: {
          getRecord: (id: string) => sessionRecords.get(id) ?? null,
          listRecords: () => [...sessionRecords.values()],
          getConversation: (id: string) => sessionRecords.get(id) ?? null,
          listConversations: () => [...sessionRecords.values()],
          latestClearedFrom: () => undefined,
          listClearedFrom: () => []
        }
      },
      reads: {
        subscriberCount: () => 0
      },
      hasSession: () => false,
      readStatusSummary: () => undefined,
      readUsageLimitContinue: async (sessionId: string) =>
        usageLimitContinue.get(sessionId) ?? null,
      subscribeStatus: () => () => undefined,
      publishBackgroundTasks: () => undefined
    } as unknown as StructuredAgentSessionHost
  )
  const notifications: { id: string; title: string; body: string; botId?: string }[] = []
  const running = new Set<string>()
  const awaitingOwner = new Set<string>()
  const failedTurns = new Map<string, string>()
  const receiving = new Set<string>([
    ALPHA_HOME,
    BRAVO_HOME,
    BRAVO_SIBLING,
    BRAVO_NEW_CHAT,
    CHARLIE_HOME,
    ...(state.sessionsOf.delta ? [DELTA_HOME] : [])
  ])
  const deletedBots = new Set<string>()

  vi.spyOn(runtime.parts.bots.records, 'list').mockImplementation(() =>
    bots.filter((bot) => !deletedBots.has(bot.id))
  )
  vi.spyOn(runtime.parts.bots.records, 'enabled').mockReturnValue(true)
  vi.spyOn(runtime.parts.bots.records, 'assertEnabled').mockImplementation(() => undefined)
  vi.spyOn(runtime.parts.bots.records, 'workChoices').mockReturnValue(BOT_WORK_CHOICE_DEFAULTS)
  vi.spyOn(runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
  vi.spyOn(runtime.parts.mail, 'notifyMessageArrived').mockImplementation(() => undefined)
  vi.spyOn(runtime.parts.chats, 'publishStructuredAgentSessionTab').mockResolvedValue(undefined)
  vi.spyOn(runtime.parts.bots, 'getExternalConversationSeam').mockReturnValue(null)
  vi.spyOn(runtime.parts.catalog, 'isWorkspaceNotificationMuted').mockReturnValue(false)
  vi.spyOn(runtime.parts.host, 'requireStore').mockReturnValue(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only getSettings().notifications for dispatchOwnerNotice.
    { getSettings: () => ({ notifications: {} }) } as never
  )
  vi.spyOn(runtime.parts.events.mobileNotifications, 'dispatchOwnerNotice').mockImplementation(
    (input) => {
      notifications.push({
        id: input.id ?? '',
        title: input.title,
        body: input.body,
        botId: input.botId
      })
    }
  )

  const linkJoin = new BotItemLinkJoin(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: view join reads only orchestration db when links contain dispatches.
    runtime as never,
    () => ({ pr: {}, issue: {} }),
    () => []
  )
  const chatSource = (
    bot: Pick<Bot, 'chatSessionId'>,
    chatId: string
  ): { kind: 'home' | 'chat'; title: string } => ({
    kind: chatId === bot.chatSessionId ? 'home' : 'chat',
    title: chatId === bot.chatSessionId ? 'Home Chat' : 'Side Chat'
  })
  let sendingOwedMail: Promise<void> | null = null
  const sendOwedMail = async (): Promise<void> => {
    while (sendingOwedMail) {
      await sendingOwedMail
    }
    const run = (async () => {
      const { mails } = itemsStore.owedMail(0)
      for (const owed of mails) {
        const ok = await sendBotItemMail(runtime, owed)
        if (ok) {
          itemsStore.markMailSent(owed.changes.map(({ event }) => event.id))
        }
      }
    })()
    sendingOwedMail = run
    try {
      await run
    } finally {
      if (sendingOwedMail === run) {
        sendingOwedMail = null
      }
    }
  }
  const botItemsStub = {
    store: () => remoteItems,
    openedStore: () => remoteItems,
    existingStore: async () => remoteItems,
    chatRootOf: (id: string) => state.clearedRoots?.get(id) ?? id,
    chatTitleOf: (id: string) => (id === BRAVO_NEW_CHAT ? 'Handoff Chat' : null),
    chatSource: (bot: Pick<Bot, 'chatSessionId'>, chatId: string) => chatSource(bot, chatId),
    owningChat: (item: Pick<BotItemRecord, 'chatId' | 'ownerBotId' | 'source'>) => ({
      id: item.chatId,
      kind: item.source.kind,
      title: item.source.title
    }),
    views: async (records: readonly BotItemRecord[]) =>
      botItemViewsFromRows(
        {
          join: linkJoin,
          bots: () => bots.filter((b) => !deletedBots.has(b.id)),
          owningChat: (item) => ({
            id: item.chatId,
            kind: item.source.kind,
            title: item.source.title
          })
        },
        records,
        itemsStore.viewRows(records.map((r) => r.uid)),
        false
      ),
    changed: vi.fn(),
    workersWritten: vi.fn(),
    dispatchChanged: vi.fn(),
    sendOwedMail,
    needsYouCounts: async () => ({ counts: {}, othersLast: {}, at: Date.now() }),
    numbers: { saw: vi.fn(), known: vi.fn(async () => 0) },
    withdrawReplacedQuestion: vi.fn()
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub satisfies all BotItemsHost methods used by items RPC and router.
  vi.spyOn(runtime.parts.bots, 'botItems', 'get').mockReturnValue(botItemsStub as never)

  const reads: QuestionPartyReads = {
    liveSession: (root) => root,
    chatRunning: async (sessionId) => running.has(sessionId),
    chatReceiving: (mailbox) => {
      const sid = mailbox.startsWith('orca_session_id:')
        ? mailbox.slice('orca_session_id:'.length)
        : null
      return sid && receiving.has(sid) ? sid : null
    },
    chatHandingOver: () => false,
    terminal: () => null,
    terminalHandingOver: () => false,
    botDeleted: (botId) => deletedBots.has(botId)
  }
  const reconciler = new QuestionReconciler(db, {
    reads,
    notices: (taker, messageIds) =>
      botQuestionNotices(
        runtime,
        taker,
        messageIds,
        async (sessionId): Promise<StructuredAgentSessionStatusState | null> => {
          if (awaitingOwner.has(sessionId)) {
            return {
              summary: { status: 'attention', latestPrompt: 'q' },
              latestRequest: {
                kind: 'turn',
                id: 'turn-1',
                turnState: 'running',
                outcome: null,
                settledAt: undefined
              },
              owesWork: true,
              pendingPromptIds: ['p-1']
            }
          }
          const failedId = failedTurns.get(sessionId)
          if (failedId) {
            return {
              summary: { status: 'idle', latestPrompt: '' },
              latestRequest: {
                kind: 'turn',
                id: failedId,
                turnState: 'completed',
                outcome: 'failure',
                settledAt: Date.now()
              },
              owesWork: false,
              pendingPromptIds: []
            }
          }
          return null
        }
      ),
    sessionParty: (sessionId) => `session:${sessionId}`,
    terminalParty: () => null
  })
  const stopReconciler = reconciler.start()
  vi.spyOn(runtime.parts.bots, 'questionReconciler', 'get').mockReturnValue(reconciler)

  const itemMethods = eraseRpcMethods(BOT_ITEMS_METHODS)
  function findItemMethod(name: string): RpcMethod {
    const method = itemMethods.find((m) => m.name === name)
    if (!method || isStreamingMethod(method)) {
      throw new Error(`Item method not found: ${name}`)
    }
    return method
  }

  const botCtx = (sessionId: string): RpcContext => ({
    runtime,
    orchestrationCaller: createSessionCaller(sessionId)
  })
  const terminalCtx = (): RpcContext => ({ runtime })
  const ownerCtx = (): RpcContext => ({
    runtime,
    caller: { kind: 'desktop' }
  })

  async function callItem<T = unknown>(
    name: string,
    params: Record<string, unknown>,
    ctx: RpcContext
  ): Promise<T> {
    const method = findItemMethod(name)
    const parsed = method.params ? method.params.parse(params) : params
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: typed test helper decodes handler result for the requested RPC method.
    return (await method.handler(parsed, ctx)) as T
  }

  async function callOrch<T = unknown>(
    name: string,
    params: Record<string, unknown>,
    sessionIdOrCtx: string | RpcContext
  ): Promise<T> {
    const ctx = typeof sessionIdOrCtx === 'string' ? botCtx(sessionIdOrCtx) : sessionIdOrCtx
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: typed test helper decodes handler result for the requested orchestration RPC method.
    return (await rpcHarness.call(name, params, ctx)) as T
  }

  async function quiesce(): Promise<void> {
    for (let i = 0; i < 6; i++) {
      await new Promise((resolve) => setImmediate(resolve))
      await reconciler.settled()
      await flushPendingDelegatedQuestionResolutions()
    }
  }

  function setRunning(sessionId: string, active: boolean): void {
    if (active) {
      running.add(sessionId)
    } else {
      running.delete(sessionId)
    }
    reconciler.chatObserved(sessionId, active)
  }

  function dispose(): void {
    stopReconciler()
    setStructuredAgentSessionHost(null)
    itemsStore.dispose()
    rpcHarness.cleanup()
    for (const key of Object.keys(state.journals)) {
      delete state.journals[key]
    }
    state.closedChats.clear()
    state.queueCards.clear()
    state.unindexedSessions?.clear()
    state.refusedSendCardless?.clear()
    state.clearedSuccessors?.clear()
    state.clearedRoots?.clear()
    removeTreeKeepingLinkTargetsSync(dir)
  }

  return {
    dir,
    db,
    runtime,
    itemsStore,
    bots,
    notifications,
    running,
    awaitingOwner,
    failedTurns,
    usageLimitContinue,
    receiving,
    deletedBots,
    reconciler,
    botCtx,
    terminalCtx,
    ownerCtx,
    callItem,
    callOrch,
    sendOwedMail,
    quiesce,
    setRunning,
    dispose
  }
}
