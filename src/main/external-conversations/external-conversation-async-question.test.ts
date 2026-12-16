import { afterEach, describe, expect, it } from 'vitest'
import type { AgentPaneChange } from '../agent-hooks/observations/agent-transition-detector'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionExecutionLocation } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentStatusIpcPayload } from '../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import {
  newestOpenStructuredAgentSessionAsyncQuestion,
  structuredAgentSessionAwaitsAnswer
} from '../../shared/agent-session/view/structured-agent-session-async-questions'
import { CODEX_ASYNC_QUESTION_TOOL } from '../../shared/native-chat/input/questions/codex-async-question-input'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { ConnectorPromptCards } from './connector-prompt-cards'
import { chatPaneKey, type ConversationChat } from './external-conversation-chat'
import { DeliveryReceipts } from './external-conversation-delivery-receipts'
import type { ConversationEvent, ConversationSnapshot } from './external-conversation-events'
import type { ExternalConversationHost } from './external-conversation-host'
import type { ExternalConversationLinkStore } from './external-conversation-link-index'
import { ExternalConversationSeam } from './external-conversation-seam'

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

function createRig() {
  const db = new OrchestrationDb(':memory:')
  const link: ExternalConversationLink = {
    ...THREAD,
    sessionId: SESSION_ID,
    agent: 'codex',
    paneKey: PANE_KEY,
    bot: { kind: 'bot', botId: 'bot-demo-1' },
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
  let row: AgentStatusIpcPayload | null = null
  const sentTexts: string[] = []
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
      receivedAt: Date.now(),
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
      activeTurnOpener: working ? OPENER : null,
      asyncQuestionOpener: currentOpenQuestion() ? OPENER : null,
      actionablePrompts: []
    }),
    conversation: async () => ({
      journal: { queuedMessages: { returned: async () => [] } }
    }),
    currentWork: async () => ({ actionablePrompts: () => [] }),
    send: async (
      _caller: unknown,
      input: {
        body: { blocks: { type: string; text?: string }[] }
        beforeRun?: () => void
      }
    ) => {
      input.beforeRun?.()
      const text = input.body.blocks.map((b) => b.text ?? '').join('')
      sentTexts.push(text)
      const seq = (items.at(-1)?.sequence ?? 0) + 1
      items = [
        ...items,
        seq === 1
          ? OPENER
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
  const retired: { id: string; kind: string }[] = []
  let cardSeq = 0
  const ops = {
    post: async () => ({ id: `card-${++cardSeq}` }),
    retire: async (list: readonly { id: string }[], why: { kind: string }) => {
      for (const c of list) {
        retired.push({ id: c.id, kind: why.kind })
      }
    }
  }
  const pendingHandlers: Promise<unknown>[] = []
  const unwatch = seam.watch(host, (event) => {
    if (event.kind !== 'snapshot') {
      events.push(event)
      pendingHandlers.push(cards.handle(event, ops))
    }
  })

  return {
    seam,
    host,
    events,
    sentTexts,
    cards,
    retired,
    flush: async () => {
      await Promise.all(pendingHandlers.splice(0))
      await new Promise((r) => setTimeout(r, 0))
      await Promise.all(pendingHandlers.splice(0))
    },
    startTurn: async () => {
      await seam.send(host, THREAD, 'delivery-1', { text: 'Ask me a color' })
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

    // Button press formats answer down the incoming-message path; second press is refused.
    expect(await r.seam.answer(r.host, THREAD, 'ask-color-1', '1')).toEqual({ outcome: 'accepted' })
    expect(r.sentTexts.at(-1)).toBe('> Pick a color?\n\nRed')
    expect(await r.seam.answer(r.host, THREAD, 'ask-color-1', '2')).toEqual({
      outcome: 'refused',
      reason: 'prompt_not_pending'
    })
  })

  it('closes the open question on typed message, /clear, and Skip, refusing later presses', async () => {
    for (const close of [
      (r: ReturnType<typeof createRig>) => r.deliverHumanMessage('Blue please'),
      (r: ReturnType<typeof createRig>) => r.clearChat(),
      (r: ReturnType<typeof createRig>) => r.skip('ask-close-1')
    ]) {
      const r = (active = createRig())
      await r.startTurn()
      r.ask('ask-close-1', [{ title: 'Deploy now?', options: ['Yes', 'No'] }])
      await r.endTurn()
      await r.flush()
      expect(r.cards.find('card-1')).toEqual({ id: 'card-1' })

      close(r)
      await r.flush()

      expect(r.events.at(-1)).toMatchObject({
        kind: 'prompt',
        answered: true,
        prompt: { promptId: 'ask-close-1' }
      })
      expect(r.cards.find('card-1')).toBeUndefined()
      expect(r.retired).toEqual([{ id: 'card-1', kind: 'answered' }])
      expect(await r.seam.answer(r.host, THREAD, 'ask-close-1', '1')).toEqual({
        outcome: 'refused',
        reason: 'prompt_not_pending'
      })
      r.cleanup()
      active = null
    }
  })

  it('keeps multi-part and free-text-only questions as plain turn-end text without cards', async () => {
    const r = (active = createRig())
    await r.startTurn()
    r.ask('ask-multi-1', [
      { title: 'First?', options: ['A', 'B'] },
      { title: 'Second?', options: ['C', 'D'] }
    ])
    await r.endTurn()
    await r.flush()

    expect(r.events.filter((e) => e.kind === 'prompt')).toEqual([])
    expect(r.events.find((e) => e.kind === 'turn-ended')).toMatchObject({
      lastAssistantMessage: 'First?\n- A\n- B\n\nSecond?\n- C\n- D'
    })
  })
})
