import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentPaneChange } from '../agent-hooks/observations/agent-transition-detector'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionExecutionLocation } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentStatusIpcPayload } from '../../shared/agent-status/contracts/agent-status-ipc-payload'
import { CONNECTOR_CLOUD_PROMPTS_CLOSED_FEATURE } from '../../shared/connectors/connector-cloud-contract'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import {
  newestOpenStructuredAgentSessionAsyncQuestion,
  structuredAgentSessionAwaitsAnswer
} from '../../shared/agent-session/view/structured-agent-session-async-questions'
import { CODEX_ASYNC_QUESTION_TOOL } from '../../shared/native-chat/input/questions/codex-async-question-input'
import { toConnectorEvent } from '../connector-cloud/connector-event-wire'
import { createIMessageBridge } from '../imessage/imessage-bridge'
import type { SelfRow } from '../imessage/chat-db-reader'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { ConnectorPromptCards } from './connector-prompt-cards'
import { chatPaneKey, type ConversationChat } from './external-conversation-chat'
import { DeliveryReceipts } from './external-conversation-delivery-receipts'
import type { ConversationEvent } from './external-conversation-events'
import type { ExternalConversationHost } from './external-conversation-host'
import type { ExternalConversationLinkStore } from './external-conversation-link-index'
import { ExternalConversationSeam } from './external-conversation-seam'
import type { ConversationKey } from './external-conversation-types'
import { asLocalBridge } from './external-conversation-watch-audiences'

const SESSION_ID = 'async-fixes-chat-1'
const PANE_KEY = chatPaneKey(SESSION_ID)
const FOLDER_ID = 'async-fixes-home-1'
const THREAD = { source: 'slack' as const, externalId: 'T0FIX:C0FIX:1700000010.000100:U0FIX' }
const SCOPE: AgentSessionExecutionLocation = {
  executionHostId: LOCAL_EXECUTION_HOST_ID,
  wslDistro: null,
  workspaceId: folderWorkspaceKey(FOLDER_ID),
  workspaceKind: 'folder'
}

type TurnCompletionEvent =
  | {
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
  | {
      type: 'prompt'
      prompt: {
        sessionId: string
        promptId: string
      }
    }

function createRig(options?: { conversation?: ConversationKey; localBridge?: boolean }) {
  const db = new OrchestrationDb(':memory:')
  const conversation = options?.conversation ?? THREAD
  const opener: AgentJournalRenderItem = {
    itemId: 'user-open-fix-1',
    revision: 1,
    sequence: 1,
    observedAt: 100,
    body: {
      kind: 'message',
      role: 'user',
      origin: 'connector',
      connectorConversation: conversation,
      blocks: [{ type: 'text', text: 'Ask me a color' }]
    }
  }
  const link: ExternalConversationLink = {
    ...conversation,
    sessionId: SESSION_ID,
    agent: 'codex',
    paneKey: PANE_KEY,
    bot: { kind: 'bot', botId: 'bot-fix-1' },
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
  let actionablePrompts: AgentJournalRenderItem[] = []
  let skippedThrough: string | undefined
  let working = false
  let row: AgentStatusIpcPayload | null = null
  const sentTexts: string[] = []
  let respondCalls = 0
  let holdRespond: Promise<void> | null = null
  const paneListeners = new Set<(change: AgentPaneChange) => void>()
  const completions = new Set<(event: TurnCompletionEvent) => void>()

  const currentOpenQuestion = () => {
    const open = newestOpenStructuredAgentSessionAsyncQuestion(items, [])
    return structuredAgentSessionAwaitsAnswer(open, skippedThrough) ? open : undefined
  }

  const notifyPane = () => {
    const awaits = currentOpenQuestion()
    row = {
      paneKey: PANE_KEY,
      state:
        actionablePrompts.length > 0
          ? 'blocked'
          : awaits
            ? 'waiting'
            : working
              ? 'working'
              : 'done',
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
        status: actionablePrompts.length > 0 ? 'attention' : working ? 'working' : 'idle',
        latestPrompt: 'Ask me a color',
        updatedAt: 2_000,
        ...(awaitsQuestion ? { awaitsAnswer: true as const, awaitsQuestion } : {})
      }
    },
    publishedWork: () => ({
      working,
      activeTurnOpener: working ? opener : null,
      asyncQuestionOpener: currentOpenQuestion() ? opener : null,
      actionablePrompts
    }),
    conversation: async () => ({
      journal: { queuedMessages: { returned: async () => [] } }
    }),
    currentWork: async () => ({ actionablePrompts: () => actionablePrompts }),
    respondToPrompt: async () => {
      respondCalls += 1
      if (holdRespond) {
        const gate = holdRespond
        holdRespond = null
        await gate
      }
      if (actionablePrompts.length === 0) {
        return { ok: false as const, refusal: { code: 'agent_session_already_resolved' as const } }
      }
      actionablePrompts = []
      return { ok: true as const }
    },
    send: async (
      _caller: unknown,
      input: { body: { blocks: { type: string; text?: string }[] }; beforeRun?: () => void }
    ) => {
      input.beforeRun?.()
      const text = input.body.blocks.map((b) => b.text ?? '').join('')
      sentTexts.push(text)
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
        items = [
          ...items,
          {
            itemId: 'turn-1',
            revision: 1,
            sequence: 2,
            observedAt: 102,
            body: {
              kind: 'turn',
              turnId: 'turn-1',
              userItemId: opener.itemId,
              state: 'running',
              startedAt: 1_000
            }
          }
        ]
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

  const seam = new ExternalConversationSeam({
    store,
    receipts: new DeliveryReceipts(() => db),
    onWorkspaceRemoved: () => () => {},
    readHookRow: (paneKey) => (paneKey === PANE_KEY ? row : null),
    onAgentPaneChange: (listener) => {
      paneListeners.add(listener)
      return () => paneListeners.delete(listener)
    },
    promptsAudience: () => true
  })

  const events: ConversationEvent[] = []
  const cards = new ConnectorPromptCards<{ id: string }>((card) => card.id)
  let cardSeq = 0
  const pendingHandlers: Promise<unknown>[] = []
  const watchHost = options?.localBridge ? asLocalBridge(host) : host
  const unwatch = seam.watch(watchHost, (event) => {
    if (event.kind !== 'snapshot') {
      events.push(event)
      pendingHandlers.push(
        cards
          .handle(event, {
            post: async () => ({ id: `card-${++cardSeq}` }),
            retire: async () => {},
            onShown: (promptId) => seam.promptShown(conversation, promptId)
          })
          .catch(() => false)
      )
    }
  })

  return {
    db,
    seam,
    host,
    conversation,
    events,
    sentTexts,
    getRespondCalls: () => respondCalls,
    holdNextRespond: () => {
      const deferred = Promise.withResolvers<void>()
      holdRespond = deferred.promise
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
    ask: (itemId: string, questions: { title: string; options?: string[] }[]) => {
      const seq = (items.at(-1)?.sequence ?? 0) + 1
      const fallback = questions
        .map((q) => [q.title, ...(q.options ?? []).map((o) => `- ${o}`)].join('\n'))
        .join('\n\n')
      items = [
        ...items,
        {
          itemId,
          revision: 1,
          sequence: seq,
          observedAt: 100 + seq,
          turnScope: { kind: 'turn', turnItemId: 'turn-1' },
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
      ]
      notifyPane()
    },
    setActionablePrompts: (next: AgentJournalRenderItem[]) => {
      actionablePrompts = next
      notifyPane()
      for (const prompt of next) {
        for (const emit of completions) {
          emit({ type: 'prompt', prompt: { sessionId: SESSION_ID, promptId: prompt.itemId } })
        }
      }
    },
    skip: (itemId: string) => {
      skippedThrough = itemId
      notifyPane()
    },
    endTurn: async () => {
      working = false
      items = items.map((i) =>
        i.itemId === 'turn-1'
          ? {
              ...i,
              revision: 2,
              body: {
                kind: 'turn',
                turnId: 'turn-1',
                userItemId: opener.itemId,
                state: 'completed',
                outcome: 'success',
                startedAt: 1_000,
                completedAt: 2_000
              }
            }
          : i
      )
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

describe('PR #71684 review-note regression tests', () => {
  it('preserves closed vs answered distinction on the connector wire when prompts.closed is supported', () => {
    const base = {
      kind: 'prompt' as const,
      conversation: THREAD,
      worktreeId: SCOPE.workspaceId,
      paneKey: PANE_KEY,
      prompt: {
        kind: 'question' as const,
        promptId: 'ask-wire-1',
        question: 'Pick a color?',
        options: [
          { id: '1', label: 'Red' },
          { id: '2', label: 'Blue' }
        ],
        byReply: true as const,
        outlivesTurn: true as const
      }
    }

    // Cloud supporting prompts.closed receives closed: true, never answered: true.
    const closedModern = toConnectorEvent(
      { ...base, closed: true },
      new Set([CONNECTOR_CLOUD_PROMPTS_CLOSED_FEATURE])
    )
    expect(closedModern).toMatchObject({ kind: 'prompt', closed: true })
    expect(closedModern).not.toHaveProperty('answered')

    // Answered prompts still carry answered: true and answeredWith, never closed: true.
    const answeredModern = toConnectorEvent(
      { ...base, answered: true, answeredWith: 'Red' },
      new Set([CONNECTOR_CLOUD_PROMPTS_CLOSED_FEATURE])
    )
    expect(answeredModern).toMatchObject({
      kind: 'prompt',
      answered: true,
      answeredWith: 'Red'
    })
    expect(answeredModern).not.toHaveProperty('closed')

    // Older clouds without prompts.closed still receive answered: true so cards close instead of reopening.
    const closedLegacy = toConnectorEvent({ ...base, closed: true }, new Set())
    expect(closedLegacy).toMatchObject({ kind: 'prompt', answered: true })
    expect(closedLegacy).not.toHaveProperty('closed')
  })

  it('releases the async-question claim when receipt storage throws synchronously so the question stays answerable', async () => {
    const r = (active = createRig())
    await r.startTurn()
    r.ask('ask-storage-1', [{ title: 'Pick a color?', options: ['Red', 'Blue'] }])
    await r.flush()

    const spy = vi.spyOn(r.db, 'beginMutationReceipt').mockImplementationOnce(() => {
      throw new Error('SQLITE_BUSY: database is locked')
    })

    // First press hits a synchronous storage error before delivery starts: refused, not unhandled.
    expect(await r.seam.answer(r.host, THREAD, 'ask-storage-1', '1')).toEqual({
      outcome: 'refused',
      reason: 'agent_not_reachable'
    })
    spy.mockRestore()

    // Once storage recovers, the same question must still be answerable (claim was released).
    expect(await r.seam.answer(r.host, THREAD, 'ask-storage-1', '1')).toEqual({
      outcome: 'accepted'
    })
    expect(r.sentTexts.at(-1)).toContain('> Pick a color?\n\nRed')
  })

  it('keeps a skipped async question out of the turn-end reply when its card was already confirmed', async () => {
    const r = (active = createRig())
    await r.startTurn()
    r.ask('ask-skip-midturn-1', [{ title: 'Pick a color?', options: ['Red', 'Blue'] }])
    await r.flush()

    // User skips the already-delivered question before the running turn completes.
    r.skip('ask-skip-midturn-1')
    await r.flush()
    await r.endTurn()
    await r.flush()

    const turnEnd = r.events.find((e) => e.kind === 'turn-ended')
    expect(turnEnd).toBeDefined()
    expect(
      turnEnd && 'lastAssistantMessage' in turnEnd ? turnEnd.lastAssistantMessage : undefined
    ).toBeUndefined()
  })

  it('preserves an open iMessage async question reply code across an intervening blocking approval', async () => {
    const key = { source: 'imessage' as const, externalId: 'imessage:gen-fix-1' }
    const owner = 'owner@example.test'
    const r = (active = createRig({ conversation: key, localBridge: true }))
    const sentReplies: { id: string; text: string }[] = []
    let incomingRows: SelfRow[] = []

    const bridge = createIMessageBridge(
      {
        generation: 'gen-fix-1',
        botId: 'bot-fix-1',
        owner,
        dedicated: false,
        address: owner,
        accountId: 'imessage-acct-fix-1',
        deliveryUnknown: false,
        pause: null
      },
      {
        bot: () => ({
          id: 'bot-fix-1',
          name: 'Scout',
          agent: 'codex',
          paused: false,
          members: []
        }),
        host: () => r.host,
        seam: r.seam,
        journal: () => ({
          read: async () => [
            {
              account: key.externalId,
              deliveryId: 'imsg-del-fix-1',
              conversation: key,
              sessionId: SESSION_ID,
              epoch: 'e1',
              messageId: 'm1',
              queued: false
            }
          ],
          readOwed: async () => [],
          fillOutcomes: async () => true,
          sent: async () => {}
        }),
        call: async (cmd) => {
          if (cmd.kind === 'scan') {
            const rows = incomingRows
            incomingRows = []
            return { rows }
          }
          if (cmd.kind === 'reply') {
            sentReplies.push({ id: cmd.reply.id, text: cmd.reply.text ?? '' })
            return { outcome: 'submitted' as const }
          }
          return { outcome: 'submitted' as const }
        },
        now: () => 2_000
      }
    )

    try {
      await r.startTurn()
      r.ask('ask-imsg-keep-code-1', [{ title: 'Pick a color?', options: ['Red', 'Blue'] }])
      await bridge.poll()

      const qReply = sentReplies.find((entry) => entry.id === 'prompt:ask-imsg-keep-code-1')
      expect(qReply).toBeDefined()
      const codeMatch = /Reply 1 ([A-F0-9]{6}) for Red/.exec(qReply!.text)
      expect(codeMatch).not.toBeNull()
      const originalCode = codeMatch![1]!

      // A blocking approval temporarily takes priority over the async question, then settles.
      const approvalItem: AgentJournalRenderItem = {
        itemId: 'approval-fix-1',
        revision: 1,
        sequence: 50,
        observedAt: 2_050,
        body: {
          kind: 'approval',
          title: 'Bash',
          detail: null,
          options: [
            { id: 'allow', label: 'Allow' },
            { id: 'deny', label: 'Deny' }
          ],
          resolution: {
            state: 'pending',
            selectedOptionId: null,
            resolvedBy: null,
            resolvedAt: null
          }
        }
      }
      r.setActionablePrompts([approvalItem])
      await bridge.poll()
      expect(sentReplies.some((entry) => entry.id === 'prompt:approval-fix-1')).toBe(true)

      r.setActionablePrompts([])
      await r.flush()

      // Replying with the original code shown to the user must still answer the async question.
      incomingRows = [
        {
          id: 101,
          key: 'imsg-reply-1',
          sender: owner,
          text: `1 ${originalCode}`,
          created: 2_100,
          fromMe: false
        }
      ]
      await bridge.poll()
      expect(r.sentTexts.at(-1)).toContain('> Pick a color?\n\nRed')
      expect(
        sentReplies.filter((entry) => entry.id === 'prompt:ask-imsg-keep-code-1')
      ).toHaveLength(1)
    } finally {
      bridge.stop()
    }
  })

  it('keeps blocking approvals identical to main across reconnect snapshots, turn end, and two concurrent answers', async () => {
    const r = (active = createRig())
    await r.startTurn()
    const approvalItem: AgentJournalRenderItem = {
      itemId: 'approval-blocking-1',
      revision: 1,
      sequence: 60,
      observedAt: 2_060,
      body: {
        kind: 'approval',
        title: 'Bash',
        detail: null,
        options: [
          { id: 'allow', label: 'Allow' },
          { id: 'deny', label: 'Deny' }
        ],
        resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
      }
    }
    r.setActionablePrompts([approvalItem])
    await r.flush()

    // Reconnect snapshot restates the pending blocking approval without outlivesTurn.
    let reconnectedPrompt: unknown = null
    const stopReconnect = r.seam.watch(r.host, (event) => {
      if (event.kind === 'snapshot') {
        reconnectedPrompt = event.conversations[0]?.prompt ?? null
      }
    })
    stopReconnect()
    expect(reconnectedPrompt).toMatchObject({
      kind: 'approval',
      promptId: 'approval-blocking-1',
      tool: 'Bash'
    })
    expect(reconnectedPrompt).not.toHaveProperty('outlivesTurn')

    // Two concurrent answers at once: only the first succeeds; the second is refused prompt_not_pending.
    const release = r.holdNextRespond()
    const first = r.seam.answer(r.host, THREAD, 'approval-blocking-1', 'allow')
    const second = r.seam.answer(r.host, THREAD, 'approval-blocking-1', 'deny')
    release()
    const outcomes = await Promise.all([first, second])
    expect(outcomes).toContainEqual({ outcome: 'accepted' })
    expect(outcomes).toContainEqual({ outcome: 'refused', reason: 'prompt_not_pending' })
  })

  it('hydrates an at-rest linked chat with an open async question on watch start and cold answer', async () => {
    const db = new OrchestrationDb(':memory:')
    const link: ExternalConversationLink = {
      source: 'telegram',
      externalId: 'telegram:bot-9:chat-9',
      paneKey: PANE_KEY,
      sessionId: SESSION_ID,
      agent: 'codex',
      place: 'Demo DM',
      createdAt: 1_000,
      bot: { kind: 'bot', botId: 'bot-fix-1' }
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
    const sent: string[] = []
    let hydrated = false
    const opener: AgentJournalRenderItem = {
      itemId: 'user-open-1',
      revision: 0,
      sequence: 1,
      observedAt: 1_010,
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'Ask me a shape' }],
        origin: 'connector',
        connectorDelivery: {
          account: 'telegram:bot-9',
          conversation: { source: 'telegram', externalId: link.externalId },
          deliveryId: 'd-open'
        }
      }
    }
    const openQuestion = {
      itemId: 'ask-restart-1',
      text: 'Second shape?',
      singlePick: true,
      options: [{ label: 'Triangle' }, { label: 'Star' }]
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test stub implementing the ConversationChat methods exercised by restart hydration and cold answer.
    const chat = {
      deps: {
        store: {
          getConversation: () => ({ currentFence: 2, provider: 'codex' }),
          getRecord: () => ({ provider: 'codex' })
        }
      },
      publishedWork: () =>
        hydrated
          ? {
              actionablePrompts: [],
              activeTurnOpener: null,
              asyncQuestionOpener: opener,
              promptStandings: { cursor: { epoch: 'e1', sequence: 2 }, items: {} }
            }
          : undefined,
      readStatusSummary: () =>
        hydrated
          ? {
              sessionId: SESSION_ID,
              status: 'idle',
              awaitsAnswer: true,
              awaitsQuestion: openQuestion
            }
          : undefined,
      currentWork: async () => null,
      subscribeTurnCompletions: () => () => {},
      journalReads: async () => ({
        statusState: async () => ({ summary: { openAsyncQuestion: openQuestion } })
      }),
      conversation: async () => {
        hydrated = true
        return { journal: { queuedMessages: { returned: async () => [] } } }
      },
      hydrateStatus: async () => {},
      send: async (
        _scope: unknown,
        params: { body: { blocks: { type: string; text?: string }[] }; beforeRun?: () => void }
      ) => {
        params.beforeRun?.()
        sent.push(params.body.blocks.map((b) => b.text ?? '').join(''))
        hydrated = false
        return {
          ok: true as const,
          replayed: false,
          fence: 2,
          cursor: { epoch: 'e1', sequence: 3 },
          value: {
            clientMessageId: 'cm-restart-1',
            submission: { clientMessageId: 'cm-restart-1', dispatchState: 'accepted' }
          }
        }
      }
    } as unknown as ConversationChat
    const host: ExternalConversationHost = {
      chat: { current: () => chat, ensure: async () => chat, onChanged: () => () => {} },
      bots: {
        refusal: () => null,
        open: async () => ({
          worktreeId: SCOPE.workspaceId,
          sessionId: SESSION_ID,
          agent: 'codex'
        }),
        workLinks: async () => []
      }
    }
    const seam = new ExternalConversationSeam({
      store,
      receipts: new DeliveryReceipts(() => db),
      onWorkspaceRemoved: () => () => {},
      readHookRow: () => null,
      onAgentPaneChange: () => () => {},
      promptsAudience: () => true
    })
    try {
      const seen: ConversationEvent[] = []
      const unwatch = seam.watch(asLocalBridge(host), (event) => {
        if (event.kind !== 'snapshot') {
          seen.push(event)
        }
      })
      await vi.waitFor(() =>
        expect(seen.some((e) => e.kind === 'prompt' && e.prompt.promptId === 'ask-restart-1')).toBe(
          true
        )
      )
      unwatch()

      // Simulate cold answer before watch hydration (at-rest chat): hydrates and delivers.
      hydrated = false
      const res = await seam.answer(
        host,
        { source: 'telegram', externalId: link.externalId },
        'ask-restart-1',
        '1'
      )
      expect(res).toEqual({ outcome: 'accepted' })
      expect(sent).toEqual(['> Second shape?\n\nTriangle'])
    } finally {
      seam.dispose('connectors_disabled')
      db.close()
    }
  })
})
