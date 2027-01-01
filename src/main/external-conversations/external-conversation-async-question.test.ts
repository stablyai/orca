import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentPaneChange } from '../agent-hooks/observations/agent-transition-detector'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionExecutionLocation } from '#shared/agent-session/lifecycle/agent-session-record'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import {
  newestOpenStructuredAgentSessionAsyncQuestion,
  structuredAgentSessionAwaitsAnswer
} from '#shared/agent-session/view/structured-agent-session-async-questions'
import { CODEX_ASYNC_QUESTION_TOOL } from '#shared/native-chat/input/questions/codex-async-question-input'
import { deliverLarkTopicTurn } from '../lark/lark-topic-turn'
import type { TelegramRoutedMessage } from '../telegram/telegram-addressing'
import { buildTelegramStartInput } from '../telegram/telegram-media'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { dispatchDelivery } from '../connector-cloud/connector-deliveries'
import { toConnectorEvent } from '../connector-cloud/connector-event-wire'
import { ConnectorTurnEvents } from '../connector-cloud/connector-turn-events'
import { ConnectorPromptCards } from './connector-prompt-cards'
import { asLocalBridge } from './external-conversation-watch-audiences'
import { chatPaneKey, type ConversationChat } from './external-conversation-chat'
import { DeliveryReceipts } from './external-conversation-delivery-receipts'
import type { ConversationEvent, ConversationSnapshot } from './external-conversation-events'
import type { ExternalConversationHost } from './external-conversation-host'
import { cardShown, expectCard, withoutShownCard } from './external-conversation-late-cards'
import type { ExternalConversationLinkStore } from './external-conversation-link-index'
import { ExternalConversationSeam } from './external-conversation-seam'
import { quietSeamDeps } from './external-conversation-seam-deps.test-fixture'
import type { ConversationKey } from './external-conversation-types'
import { deliverLocalMessage } from './local-connector-admission'

const SESSION_ID = 'async-question-chat-1'
const PANE_KEY = chatPaneKey(SESSION_ID)
const FOLDER_ID = 'async-question-home-1'
const THREAD = { source: 'slack' as const, externalId: 'T0DEMO:C0DEMO:1700000001.000100:U0DEMO' }
const SCOPE: AgentSessionExecutionLocation = {
  executionHostId: LOCAL_EXECUTION_HOST_ID,
  wslDistro: null,
  workspaceId: folderWorkspaceKey(FOLDER_ID),
  workspaceKind: 'folder'
}

// Late cards outlive a rig, and every rig's turn has the same number.
const ownThread = (name: string) => ({ ...THREAD, externalId: `T0DEMO:C0DEMO:${name}:U0DEMO` })

function endsLate(externalId: string, promptId: string | null, turnId: number, turn: object) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: expectCard reads only readTurn and turnId.
  const end = { news: { readTurn: async () => turn }, ended: { turnId } } as unknown as Parameters<
    typeof expectCard
  >[0]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: expectCard reads only the conversation and bot.
  const link = { ...THREAD, externalId, bot: {} } as ExternalConversationLink
  return expectCard(end, link, promptId).readTurn()
}

type TurnCompletionEvent = {
  type: 'completion'
  completion: {
    scope: AgentSessionExecutionLocation
    sessionId: string
    turnId: string
    outcome: 'success'
    completedAt: number
    journalCursor: { epoch: string; sequence: number }
  }
}

const OPENER: AgentJournalRenderItem = {
  itemId: 'user-open-1',
  revision: 1,
  sequence: 1,
  observedAt: 100,
  body: {
    kind: 'message',
    role: 'user',
    origin: 'connector',
    connectorConversation: THREAD,
    blocks: [{ type: 'text', text: 'Ask me a color' }]
  }
}

function asyncQuestionRow(
  itemId: string,
  sequence: number,
  questions: { title: string; options?: string[] }[],
  turnItemId = 'turn-1'
): AgentJournalRenderItem {
  const fallback = questions
    .map((q) => [q.title, ...(q.options ?? []).map((o) => `- ${o}`)].join('\n'))
    .join('\n\n')
  return {
    itemId,
    revision: 1,
    sequence,
    observedAt: 100 + sequence,
    turnScope: { kind: 'turn', turnItemId },
    body: {
      kind: 'message',
      role: 'assistant',
      blocks: [
        { type: 'text', text: fallback },
        {
          type: 'tool-call',
          name: CODEX_ASYNC_QUESTION_TOOL,
          callId: `call-${itemId}`,
          input: { questions }
        }
      ]
    }
  }
}

function turnRow(
  itemId: string,
  sequence: number,
  state: 'running' | 'completed'
): AgentJournalRenderItem {
  return {
    itemId,
    revision: state === 'completed' ? 2 : 1,
    sequence,
    observedAt: 100 + sequence,
    body: {
      kind: 'turn',
      turnId: itemId,
      userItemId: OPENER.itemId,
      state,
      ...(state === 'completed' ? { outcome: 'success' as const, completedAt: 2_000 } : {}),
      startedAt: 1_000
    }
  }
}

function createRig(options?: {
  conversation?: ConversationKey
  bot?: ExternalConversationLink['bot']
  localBridge?: boolean
  postCard?: boolean | (() => Promise<{ id: string } | null>)
}) {
  const db = new OrchestrationDb(':memory:')
  const conversation = options?.conversation ?? THREAD
  const opener: AgentJournalRenderItem = {
    ...OPENER,
    body: {
      kind: 'message',
      role: 'user',
      origin: 'connector',
      ...(options?.bot !== undefined || !('bot' in (options ?? {}))
        ? { connectorConversation: conversation }
        : {}),
      blocks: [{ type: 'text', text: 'Ask me a color' }]
    }
  }
  const link: ExternalConversationLink = {
    ...conversation,
    sessionId: SESSION_ID,
    agent: 'codex',
    paneKey: PANE_KEY,
    ...('bot' in (options ?? {})
      ? options?.bot
        ? { bot: options.bot }
        : {}
      : { bot: { kind: 'bot', botId: 'bot-demo-1' } }),
    place: 'Demo DM',
    createdAt: 100
  }
  const folder = { id: FOLDER_ID, externalConversations: [link] }
  const store: ExternalConversationLinkStore = {
    getWorktreeMeta: () => undefined,
    setWorktreeMeta: () => {},
    getRepos: () => [],
    getAllWorktreeMeta: () => ({}),
    getFolderWorkspaces: () => [folder],
    getFolderWorkspace: (id) => (id === FOLDER_ID ? folder : undefined),
    updateFolderWorkspace: () => {}
  }
  let items: AgentJournalRenderItem[] = []
  let clearFloor = 0
  let skippedThrough: string | undefined
  let working = false
  let failSend = false
  let holdNextSend: Promise<void> | null = null
  let row: AgentStatusIpcPayload | null = null
  const sentTexts: string[] = []
  const sentBodies: Record<string, unknown>[] = []
  const paneListeners = new Set<(change: AgentPaneChange) => void>()
  const completions = new Set<(event: TurnCompletionEvent) => void>()

  const currentOpenQuestion = () => {
    const visible = items.filter((item) => item.sequence > clearFloor)
    const open = newestOpenStructuredAgentSessionAsyncQuestion(visible, [])
    return structuredAgentSessionAwaitsAnswer(open, skippedThrough) ? open : undefined
  }

  const notifyPane = () => {
    const awaits = currentOpenQuestion()
    row = {
      paneKey: PANE_KEY,
      state: awaits ? 'waiting' : working ? 'working' : 'done',
      prompt: '',
      connectionId: null,
      receivedAt: 2_000,
      stateStartedAt: working ? 1_000 : 2_000,
      structuredHost: 'owned'
    }
    for (const listener of paneListeners) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ConversationEvents reads only paneKey.
      listener({ paneKey: PANE_KEY } as AgentPaneChange)
    }
  }

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal ConversationChat implementing host reads/sends exercised by the seam.
  const chat = {
    deps: { store: { getConversation: () => ({ currentFence: 1, provider: 'codex' }) } },
    readStatusSummary: () => {
      const awaitsQuestion = currentOpenQuestion()
      return {
        sessionId: SESSION_ID,
        workspaceId: SCOPE.workspaceId,
        agent: 'codex',
        status: working ? 'working' : 'idle',
        latestPrompt: 'Ask me a color',
        updatedAt: 2_000,
        ...(awaitsQuestion ? { awaitsAnswer: true as const, awaitsQuestion } : {})
      }
    },
    publishedWork: () => ({
      working,
      activeTurnOpener: working ? opener : null,
      asyncQuestionOpener: currentOpenQuestion() ? opener : null,
      actionablePrompts: []
    }),
    conversation: async () => ({
      journal: { queuedMessages: { returned: async () => [] } }
    }),
    currentWork: async () => ({ actionablePrompts: () => [] }),
    send: async (
      _caller: unknown,
      input: {
        body: { blocks: { type: string; text?: string }[] } & Record<string, unknown>
        beforeRun?: () => void
      }
    ) => {
      if (holdNextSend) {
        const gate = holdNextSend
        holdNextSend = null
        await gate
      }
      if (failSend) {
        throw new Error('runtime_disconnected')
      }
      input.beforeRun?.()
      const text = input.body.blocks.map((b) => b.text ?? '').join('')
      sentTexts.push(text)
      sentBodies.push(input.body)
      const seq = (items.at(-1)?.sequence ?? 0) + 1
      items = [
        ...items,
        seq === 1
          ? opener
          : {
              itemId: `user-msg-${seq}`,
              revision: 1,
              sequence: seq,
              observedAt: 2_000 + seq,
              body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
            }
      ]
      if (seq === 1) {
        items = [...items, turnRow('turn-1', 2, 'running')]
        working = true
      }
      return {
        ok: true as const,
        replayed: false,
        fence: 1,
        cursor: { epoch: 'e1', sequence: items.at(-1)!.sequence },
        value: {
          clientMessageId: `cm-${seq}`,
          submission: { clientMessageId: `cm-${seq}`, dispatchState: 'accepted' }
        }
      }
    },
    subscribeTurnCompletions: (sub: { emit: (event: TurnCompletionEvent) => void }) => {
      completions.add(sub.emit)
      return () => completions.delete(sub.emit)
    },
    journalReads: async () => ({
      operationWindow: async () => ({
        snapshot: {
          cursor: { epoch: 'e1', sequence: items.at(-1)?.sequence ?? 0 },
          items,
          submissions: []
        }
      }),
      item: async (id: string) => items.find((i) => i.itemId === id) ?? null,
      canonicalItemIds: async (ids: readonly string[]) =>
        ids.map((itemId) => ({ itemId, canonicalItemId: itemId })),
      latestTaskList: async () => null
    })
  } as unknown as ConversationChat

  const host: ExternalConversationHost = {
    chat: { current: () => chat, ensure: async () => chat, onChanged: () => () => {} },
    bots: {
      refusal: () => null,
      open: async () => ({ worktreeId: SCOPE.workspaceId, sessionId: SESSION_ID, agent: 'codex' }),
      workLinks: async () => []
    }
  }

  const seam = new ExternalConversationSeam(
    quietSeamDeps({
      store,
      receipts: new DeliveryReceipts(() => db),
      readHookRow: (paneKey) => (paneKey === PANE_KEY ? row : null),
      onAgentPaneChange: (listener) => {
        paneListeners.add(listener)
        return () => paneListeners.delete(listener)
      },
      promptsAudience: () => true
    })
  )

  const events: ConversationEvent[] = []
  const cards = new ConnectorPromptCards<{ id: string }>((card) => card.id)
  const retired: { id: string; kind: string }[] = []
  let cardSeq = 0
  const ops = {
    post: async () =>
      typeof options?.postCard === 'function'
        ? options.postCard()
        : options?.postCard === false
          ? null
          : { id: `card-${++cardSeq}` },
    retire: async (list: readonly { id: string }[], why: { kind: string }) => {
      for (const c of list) {
        retired.push({ id: c.id, kind: why.kind })
      }
    },
    onShown: (promptId: string) => seam.promptShown(conversation, promptId)
  }
  const pendingHandlers: Promise<unknown>[] = []
  const watchHost = options?.localBridge ? asLocalBridge(host) : host
  const unwatch = seam.watch(watchHost, (event) => {
    if (event.kind !== 'snapshot') {
      events.push(event)
      pendingHandlers.push(cards.handle(event, ops).catch(() => false))
    }
  })

  return {
    seam,
    host,
    conversation,
    events,
    sentTexts,
    sentBodies,
    cards,
    retired,
    setFailSend: (value: boolean) => {
      failSend = value
    },
    holdNextSend: () => {
      const deferred = Promise.withResolvers<void>()
      holdNextSend = deferred.promise
      return deferred.resolve
    },
    flush: async () => {
      await Promise.all(pendingHandlers.splice(0))
      await new Promise((r) => setTimeout(r, 0))
      await Promise.all(pendingHandlers.splice(0))
    },
    startTurn: async () => {
      await seam.send(host, conversation, 'delivery-1', { text: 'Ask me a color' })
      notifyPane()
    },
    ask: (
      itemId: string,
      questions: { title: string; options?: string[] }[],
      extraText?: string
    ) => {
      const seq = (items.at(-1)?.sequence ?? 0) + 1
      items = [...items, asyncQuestionRow(itemId, seq, questions)]
      if (extraText) {
        items = [
          ...items,
          {
            itemId: `${itemId}-prose`,
            revision: 1,
            sequence: seq + 1,
            observedAt: 100 + seq + 1,
            turnScope: { kind: 'turn', turnItemId: 'turn-1' },
            body: {
              kind: 'message',
              role: 'assistant',
              blocks: [{ type: 'text', text: extraText }]
            }
          }
        ]
      }
      notifyPane()
    },
    endTurn: async () => {
      working = false
      items = items.map((i) => (i.itemId === 'turn-1' ? turnRow('turn-1', 2, 'completed') : i))
      const seq = items.at(-1)?.sequence ?? 0
      notifyPane()
      for (const emit of completions) {
        emit({
          type: 'completion',
          completion: {
            scope: SCOPE,
            sessionId: SESSION_ID,
            turnId: 'turn-1',
            outcome: 'success',
            completedAt: 2_000,
            journalCursor: { epoch: 'e1', sequence: seq }
          }
        })
      }
      await new Promise((r) => setTimeout(r, 0))
    },
    deliverHumanMessage: (text: string) => {
      const seq = (items.at(-1)?.sequence ?? 0) + 1
      items = [
        ...items,
        {
          itemId: `human-${seq}`,
          revision: 1,
          sequence: seq,
          observedAt: 3_000 + seq,
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
        }
      ]
      notifyPane()
    },
    refresh: notifyPane,
    clearChat: () => {
      clearFloor = items.at(-1)?.sequence ?? 0
      notifyPane()
    },
    skip: (itemId: string) => {
      skippedThrough = itemId
      notifyPane()
    },
    takeSnapshot: (): ConversationSnapshot => {
      let snap!: ConversationSnapshot
      const stop = seam.watch(host, (event) => {
        if (event.kind === 'snapshot') {
          snap = event
        }
      })
      stop()
      return snap
    },
    cleanup: () => {
      unwatch()
      seam.dispose('connectors_disabled')
      db.close()
    }
  }
}

let active: ReturnType<typeof createRig> | null = null
afterEach(() => {
  active?.cleanup()
  active = null
})

describe('non-blocking async question state rule', () => {
  it('survives turn end, omits duplicate turn-end text, answers via button and refuses second press', async () => {
    const r = (active = createRig())
    await r.startTurn()
    r.ask('ask-color-1', [{ title: 'Pick a color?', options: ['Red', 'Blue'] }])
    await r.flush()

    expect(r.events.filter((e) => e.kind === 'prompt')).toEqual([
      expect.objectContaining({
        kind: 'prompt',
        prompt: expect.objectContaining({
          kind: 'question',
          promptId: 'ask-color-1',
          question: 'Pick a color?',
          byReply: true,
          outlivesTurn: true,
          options: [
            { id: '1', label: 'Red' },
            { id: '2', label: 'Blue' }
          ]
        })
      })
    ])
    expect(r.cards.find('card-1')).toEqual({ id: 'card-1' })

    await r.endTurn()
    await r.flush()

    // Card survives turn end, turn-end omits duplicate question text, and question re-emits for cloud.
    expect(r.cards.find('card-1')).toEqual({ id: 'card-1' })
    expect(r.retired).toEqual([])
    const turnEnd = r.events.find((e) => e.kind === 'turn-ended')
    expect(turnEnd).toBeDefined()
    expect(
      turnEnd && 'lastAssistantMessage' in turnEnd ? turnEnd.lastAssistantMessage : undefined
    ).toBeUndefined()
    expect(r.events.at(-1)).toMatchObject({
      kind: 'prompt',
      prompt: { promptId: 'ask-color-1', byReply: true, outlivesTurn: true }
    })
    // Reconnect snapshot still carries the open question after turn end.
    expect(r.takeSnapshot().conversations[0]?.prompt).toMatchObject({
      kind: 'question',
      promptId: 'ask-color-1',
      byReply: true,
      outlivesTurn: true
    })

    // Button press carries asker and reply stamp down the incoming-message path; second press is refused.
    const asker = {
      userId: 'U0DEMO',
      name: 'Alex',
      role: 'owner' as const,
      place: { kind: 'direct_message' as const, id: 'D0DEMO' },
      text: 'Red',
      context: []
    }
    expect(
      await r.seam.answer(r.host, THREAD, 'ask-color-1', '1', {
        deliveryId: 'ans-del-1',
        asker,
        reply: { account: 'acct-demo' }
      })
    ).toEqual({ outcome: 'accepted' })
    expect(r.sentTexts.at(-1)).toContain('> Pick a color?\n\nRed')
    expect(r.sentBodies.at(-1)).toMatchObject({
      origin: 'connector',
      asker: { role: 'owner', name: 'Alex' },
      connectorDelivery: { account: 'acct-demo', deliveryId: 'ans-del-1', conversation: THREAD }
    })
    expect(await r.seam.answer(r.host, THREAD, 'ask-color-1', '2')).toEqual({
      outcome: 'refused',
      reason: 'prompt_not_pending'
    })
  })

  const QUESTION = 'Pick a color?\n- Red\n- Blue'
  it.each<[string, number | 'network', string | undefined]>([
    ['takes the card: the answer leaves it out', 204, undefined],
    ['refuses the card: the answer still asks', 400, QUESTION],
    ['never answers about the card: the answer still asks', 'network', QUESTION]
  ])('queues card and answer before the cloud %s', async (_, status, asked) => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-late-card-'))
    const r = (active = createRig({ postCard: false, conversation: ownThread(String(status)) }))
    const queue = new ConnectorTurnEvents(dir, 'ada')
    try {
      await r.startTurn()
      r.ask(`ask-${status}`, [{ title: 'Pick a color?', options: ['Red', 'Blue'] }])
      await r.endTurn()
      await r.flush()
      r.events.forEach((event) => queue.observe(event))
      const answers: unknown[] = []
      for (let head = queue.next(1); head; head = queue.next(1)) {
        const { batch, stamp } = head
        const answer = batch.some(({ kind }) => kind === 'prompt') ? status : 204
        const request = queue.requestsFor(batch)
        request?.requestStarted(false)
        request?.requestSettled(answer)
        if (answer === 'network') {
          queue.resetLive()
        } else if (answer === 400) {
          queue.refused(stamp)
        } else {
          answers.push(...batch.filter(({ kind }) => kind === 'turn-ended'))
          queue.accepted(stamp)
        }
      }
      expect(answers).toHaveLength(1)
      expect(answers[0]).toHaveProperty('stopReason', 'success')
      expect(answers[0]).toEqual(expect.objectContaining({ lastAssistantMessage: asked }))
    } finally {
      queue.clear()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  // The cloud refuses a reply for good when it is quiet and still has words, even empty ones.
  it('sends an answer that was only its question as quiet, and the one that goes on after it whole', async () => {
    const turn = (words: string) => ({
      stamps: [{ account: 'ada', deliveryId: 'd1', conversation: THREAD }],
      withoutAsyncQuestions: () => ({ turnProse: words, turnBotProse: words })
    })
    await endsLate(THREAD.externalId, 'ask-1', 1, turn(''))
    cardShown('ask-1')
    const ids = { deliveryIds: ['d1'], answerDeliveryId: 'd1' }
    const reply = { kind: 'reply' as const, conversation: THREAD, ...ids }
    const sent = withoutShownCard({ ...reply, outcome: 'answered', prose: QUESTION })
    expect(JSON.parse(JSON.stringify(sent))).toEqual({ ...reply, outcome: 'quiet' })
    // After a usage limit, for the same message; this turn's question had its card in time.
    await endsLate(THREAD.externalId, null, 2, turn('The build passed'))
    const whole = { ...reply, outcome: 'answered' as const, prose: 'The build passed' }
    expect(withoutShownCard(whole)).toEqual(whole)
  })

  const TWO_LINES = 'Do not deploy\nunless checks pass. Run them?'
  it.each([
    ['its first line alone is an answer', 'Do not deploy', 'Do not deploy'],
    ['the whole question is a copy', TWO_LINES, undefined],
    ['the question with its choices is a copy', `${TWO_LINES}\n- Yes\n- No`, undefined]
  ])('beside a shown card, %s', async (_, said, answer) => {
    const r = (active = createRig())
    await r.startTurn()
    r.ask('ask-deploy', [{ title: TWO_LINES, options: ['Yes', 'No'] }], said)
    await r.flush()
    await r.endTurn()
    await r.flush()
    const end = r.events.find(({ kind }) => kind === 'turn-ended')
    expect(end).toMatchObject({ stopReason: 'success' })
    expect(end).toEqual(expect.objectContaining(answer ? { lastAssistantMessage: answer } : {}))
    expect(Object.hasOwn(end ?? {}, 'lastAssistantMessage')).toBe(answer !== undefined)
  })

  it('keeps the answer within the length the cloud takes, and a retry the same after a later turn', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-late-card-'))
    const r = (active = createRig({ postCard: false, conversation: ownThread('long') }))
    const queue = new ConnectorTurnEvents(dir, 'ada')
    try {
      queue.useCloudFeatures(new Set(['answers.long']))
      await r.startTurn()
      r.ask('ask-long', [{ title: 'Pick a color?', options: ['Red', 'Blue'] }], 'a'.repeat(34_000))
      await r.endTurn()
      await r.flush()
      r.events.forEach((event) => queue.observe(event))
      let head = queue.next(1)
      for (; head && head.batch[0]?.kind !== 'turn-ended'; head = queue.next(1)) {
        const request = queue.requestsFor(head.batch)
        request?.requestStarted(false)
        request?.requestSettled(204)
        queue.accepted(head.stamp)
      }
      const first = JSON.stringify(head?.batch[0])
      expect(first).not.toContain('Pick a color?')
      const end = head?.batch[0]
      const words = end?.kind === 'turn-ended' ? end.lastAssistantMessage : undefined
      expect(Buffer.byteLength(words ?? '')).toBeGreaterThan(30_000)
      expect(Buffer.byteLength(words ?? '')).toBeLessThanOrEqual(32 * 1024)
      await endsLate(ownThread('long').externalId, 'ask-next', 9, {})
      expect(JSON.stringify(queue.next(1)?.batch[0])).toBe(first)
    } finally {
      queue.clear()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('says a question was answered only when somebody wrote words of their own', async () => {
    const telegram = { source: 'telegram' as const, externalId: 'telegram:7001:5001:dm' }
    const lark = { source: 'lark' as const, externalId: 'lark:cli_demo:oc_garden' }
    const bot = { id: 'bot-demo-1', name: 'Scout', agent: 'codex' }
    const viaTelegram = (text: string, more: object = {}) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: buildTelegramStartInput reads only these fields.
      const routed = {
        bot,
        botRef: { telegramBotId: '7001', botUsername: 'scout_bot' },
        target: { telegramBotId: '7001' },
        message: { chat: {}, text, ...more },
        senderId: '5001',
        role: 'owner',
        isDm: true,
        context: []
      } as unknown as TelegramRoutedMessage
      return (r: ReturnType<typeof createRig>) =>
        deliverLocalMessage(
          r.seam,
          r.host,
          telegram,
          'm-2',
          buildTelegramStartInput(routed, text, [])
        )
    }
    const viaLark = (text: string, msgType = 'text', images: string[] = []) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a named sender outside a topic needs no Lark read or saved state.
      const params = {
        client: {},
        stateStore: {},
        containerId: 'oc_garden',
        externalId: lark.externalId,
        existingThread: null,
        images,
        text,
        routed: {
          app: { appId: 'cli_demo' },
          bot,
          event: {
            messageId: 'm-2',
            msgType,
            chatId: 'oc_garden',
            senderOpenId: 'ou_maya',
            senderType: 'user',
            mentions: []
          },
          text,
          role: 'owner',
          senderName: 'Maya',
          isGroup: true,
          mentionedBot: true,
          teammateContext: []
        },
        getRouter: () => ({ roleNow: () => 'owner' }),
        now: () => 1
      } as unknown as Parameters<typeof deliverLarkTopicTurn>[0]
      return async (r: ReturnType<typeof createRig>) =>
        (await deliverLarkTopicTurn({ ...params, seam: r.seam, host: r.host })).delivery
    }
    const closedAs = async (
      conversation: ConversationKey,
      deliver: (r: ReturnType<typeof createRig>) => Promise<unknown>
    ) => {
      active?.cleanup()
      const r = (active = createRig({ conversation }))
      await r.startTurn()
      r.ask('ask-1', [{ title: 'Pick a color?', options: ['Red', 'Blue'] }])
      await r.flush()
      expect(await deliver(r)).toEqual({ outcome: 'accepted' })
      await r.endTurn()
      await r.flush()
      return r.retired.map(({ kind }) => kind)
    }

    expect(await closedAs(telegram, viaTelegram('Blue'))).toEqual(['answered_here'])
    expect(await closedAs(telegram, viaTelegram('Red', { forward_origin: {} }))).toEqual(['closed'])
    expect(await closedAs(telegram, viaTelegram('@scout_bot'))).toEqual(['closed'])
    const byName = { type: 'text_mention', offset: 0, length: 5, user: { id: 7001 } }
    expect(await closedAs(telegram, viaTelegram('Scout', { entities: [byName] }))).toEqual([
      'closed'
    ])
    expect(await closedAs(telegram, viaTelegram('Scout Red', { entities: [byName] }))).toEqual([
      'answered_here'
    ])
    expect(await closedAs(lark, viaLark('Blue'))).toEqual(['answered_here'])
    // Orca couldn't read what the bundle holds.
    expect(await closedAs(lark, viaLark('Merged and Forwarded Message', 'merge_forward'))).toEqual([
      'closed'
    ])
    expect(await closedAs(lark, viaLark(''))).toEqual(['closed'])
    // Only a tag, in reply to an older picture.
    expect(await closedAs(lark, viaLark('', 'text', ['/invented/beds.png']))).toEqual(['closed'])
  })

  it('refuses a queued button answer when an earlier typed message closes the question first', async () => {
    const r = (active = createRig())
    await r.startTurn()
    r.ask('ask-race-1', [{ title: 'Pick a color?', options: ['Red', 'Blue'] }])
    await r.flush()

    const releaseTyped = r.holdNextSend()
    const typed = r.seam.send(r.host, THREAD, 'typed-m-1', { text: 'Actually go with Blue' })
    const button = r.seam.answer(r.host, THREAD, 'ask-race-1', '1')
    releaseTyped()

    expect(await typed).toEqual({ outcome: 'accepted' })
    expect(await button).toEqual({ outcome: 'refused', reason: 'prompt_not_pending' })
    expect(r.sentTexts).toEqual(['Ask me a color', 'Actually go with Blue'])
  })

  // As the cloud sends each message; a tag without words looks like this in each place.
  const TAG = '(mentioned you with no message)'
  const sent = (
    source: 'slack' | 'discord' | 'teams',
    kind: 'public_channel' | 'channel' | 'direct_message',
    text: string,
    flags: object
  ) => ({
    kind: 'send',
    deliveryId: 'send-1',
    seq: 2,
    conversation: { source, externalId: THREAD.externalId },
    text,
    asker: { userId: 'U0DEMO', role: 'owner', place: { kind, id: 'C0DEMO' }, text, context: [] },
    ...flags,
    askedAt: 1_000,
    expiresAt: 60_000
  })
  type Rig = ReturnType<typeof createRig>
  const deliver = (raw: ReturnType<typeof sent>) => (r: Rig) =>
    dispatchDelivery(r.seam, r.host, { runTrigger: async () => false }, raw, () => 60_000)?.done

  it.each<[string, 'slack' | 'discord' | 'teams', (r: Rig) => unknown]>([
    [
      'a tag alone in a Slack thread',
      'slack',
      deliver(sent('slack', 'public_channel', TAG, { mentioned: true }))
    ],
    [
      'a tag alone in Slack direct',
      'slack',
      deliver(sent('slack', 'direct_message', TAG, { bareMention: true }))
    ],
    [
      'a tag alone in Discord',
      'discord',
      deliver(sent('discord', 'channel', '(empty)', { mentioned: true }))
    ],
    [
      'a tag alone in a Teams thread',
      'teams',
      deliver(sent('teams', 'channel', TAG, { mentioned: true }))
    ],
    [
      'a tag alone in Teams direct',
      'teams',
      deliver(sent('teams', 'direct_message', TAG, { bareMention: true }))
    ],
    [
      'words the cloud took for no answer',
      'discord',
      deliver(sent('discord', 'channel', 'Blue', { mentioned: true }))
    ],
    ['Skip', 'slack', (r) => r.skip('ask-1')],
    ['/clear', 'slack', (r) => r.clearChat()],
    ['any message in Orca', 'slack', (r) => r.deliverHumanMessage('Blue')]
  ])('tells the cloud that %s closed the question', async (_, source, close) => {
    const conversation = { ...THREAD, source }
    const r = (active = createRig({ conversation }))
    await r.startTurn()
    r.ask('ask-1', [{ title: 'Which color?', options: ['Red', 'Blue'] }])
    await r.flush()

    await close(r)
    r.refresh()
    await r.flush()

    const told = r.events.findLast((e) => e.kind === 'prompt')
    const sentTo = (...features: string[]) => told && toConnectorEvent(told, new Set(features))
    // What the released app sends, and all a cloud that doesn't list the word is sent.
    const older = sentTo('prompts.audience')
    expect(older).toMatchObject({ answered: true })
    expect(older).not.toHaveProperty('closed')
    expect(sentTo('prompts.closed')).toStrictEqual({ ...older, closed: true })
  })
})
