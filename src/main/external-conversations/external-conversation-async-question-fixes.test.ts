import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentPaneChange } from '../agent-hooks/observations/agent-transition-detector'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionExecutionLocation } from '../../shared/agent-session/lifecycle/agent-session-record'
import { codexProviderHandle } from '../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { AgentStatusIpcPayload } from '../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import {
  newestOpenStructuredAgentSessionAsyncQuestion,
  structuredAgentSessionAwaitsAnswer
} from '../../shared/agent-session/view/structured-agent-session-async-questions'
import { CODEX_ASYNC_QUESTION_TOOL } from '../../shared/native-chat/input/questions/codex-async-question-input'
import { SqlAgentSessionJournal } from '../native-chat/agent-session-journal/store/journal-sql-store'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionDatabase
} from '../runtime/agent-session/records/agent-session-record-store-test-harness'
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

const makeLinkStore = (link: ExternalConversationLink): ExternalConversationLinkStore => {
  const folder = { id: FOLDER_ID, externalConversations: [link] }
  return {
    getWorktreeMeta: () => undefined,
    setWorktreeMeta: () => {},
    getRepos: () => [],
    getAllWorktreeMeta: () => ({}),
    getFolderWorkspaces: () => [folder],
    getFolderWorkspace: (id) => (id === FOLDER_ID ? folder : undefined),
    updateFolderWorkspace: () => {}
  }
}

const makeHookRow = (state: AgentStatusIpcPayload['state'], at: number): AgentStatusIpcPayload => ({
  paneKey: PANE_KEY,
  state,
  prompt: '',
  connectionId: null,
  receivedAt: at,
  stateStartedAt: at,
  structuredHost: 'owned'
})

const makeSendResult = (
  id: string,
  fence: number,
  cursor: { epoch: string; sequence: number }
) => ({
  ok: true as const,
  replayed: false,
  fence,
  cursor,
  value: { clientMessageId: id, submission: { clientMessageId: id, dispatchState: 'accepted' } }
})

const makeTestHost = (chat: ConversationChat): ExternalConversationHost => ({
  chat: { current: () => chat, ensure: async () => chat, onChanged: () => () => {} },
  bots: {
    refusal: () => null,
    open: async () => ({ worktreeId: SCOPE.workspaceId, sessionId: SESSION_ID, agent: 'codex' }),
    workLinks: async () => []
  }
})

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
  const store = makeLinkStore(link)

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
    row = makeHookRow(
      actionablePrompts.length > 0 ? 'blocked' : awaits ? 'waiting' : working ? 'working' : 'done',
      working ? 1_000 : 2_000
    )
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
      } else {
        notifyPane()
      }
      return makeSendResult(`cm-${seq}`, 1, { epoch: 'e1', sequence: items.at(-1)!.sequence })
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

  const host = makeTestHost(chat)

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

const makeApprovalItem = (itemId: string, sequence: number): AgentJournalRenderItem => ({
  itemId,
  revision: 1,
  sequence,
  observedAt: 2_000 + sequence,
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
})

function createIMessageRig(generation: string) {
  const key = { source: 'imessage' as const, externalId: `imessage:${generation}` }
  const owner = 'owner@example.test'
  const r = (active = createRig({ conversation: key, localBridge: true }))
  const sentReplies: { id: string; text: string }[] = []
  let incomingRows: SelfRow[] = []
  const bridge = createIMessageBridge(
    {
      generation,
      botId: 'bot-fix-1',
      owner,
      dedicated: false,
      address: owner,
      accountId: `imessage-acct-${generation}`,
      deliveryUnknown: false,
      pause: null
    },
    {
      bot: () => ({ id: 'bot-fix-1', name: 'Scout', agent: 'codex', paused: false, members: [] }),
      host: () => r.host,
      seam: r.seam,
      journal: () => ({
        read: async () => [
          {
            account: key.externalId,
            deliveryId: `imsg-del-${generation}`,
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
        }
        return { outcome: 'submitted' as const }
      },
      now: () => 2_000
    }
  )
  let nextRowId = 1
  return {
    r,
    bridge,
    sentReplies,
    reply: (text: string) => {
      const id = nextRowId++
      incomingRows.push({
        id,
        key: `k-${generation}-${id}`,
        sender: owner,
        text,
        created: 2_000 + id * 10,
        fromMe: false
      })
    }
  }
}

describe('PR #71684 review-note regression tests', () => {
  it('marks typed connector replies as answeredHere while Skip closes without answeredHere', async () => {
    const r = (active = createRig())
    await r.startTurn()
    r.ask('ask-typed-here', [{ title: 'Pick a color?', options: ['Red', 'Blue'] }])
    await r.flush()

    // Typed reply in the same conversation closes with closed: true and answeredHere: true.
    expect(
      await r.seam.send(r.host, THREAD, 'typed-reply-here-1', { text: 'Blue please' })
    ).toEqual({ outcome: 'accepted' })
    await r.flush()
    const typedClose = r.events.find(
      (e) => e.kind === 'prompt' && e.prompt.promptId === 'ask-typed-here' && e.closed
    )
    expect(typedClose).toMatchObject({ closed: true, answeredHere: true })

    // Skip closes with closed: true and NO answeredHere.
    r.ask('ask-skip-here', [{ title: 'Pick a shape?', options: ['Circle', 'Square'] }])
    await r.flush()
    r.skip('ask-skip-here')
    await r.flush()
    const skipClose = r.events.find(
      (e) => e.kind === 'prompt' && e.prompt.promptId === 'ask-skip-here' && e.closed
    )
    expect(skipClose).toMatchObject({ closed: true })
    expect(skipClose).not.toHaveProperty('answeredHere')
  })

  it('keeps the iMessage reply code when the write result is unknown', async () => {
    const im = createIMessageRig('gen-unknown')
    try {
      await im.r.startTurn()
      im.r.ask('ask-imsg-unknown', [{ title: 'Pick a color?', options: ['Red', 'Blue'] }])
      await im.r.flush()
      await im.bridge.poll()

      const posted = im.sentReplies.find((entry) => entry.id === 'prompt:ask-imsg-unknown')
      const code = /Reply 1 ([A-F0-9]{6}) for Red/.exec(posted?.text ?? '')?.[1]
      expect(code).toBeTruthy()

      const spy = vi
        .spyOn(im.r.seam, 'answer')
        .mockResolvedValueOnce({ outcome: 'unknown', reason: 'writer_failed' })
      im.reply(`1 ${code}`)
      await im.bridge.poll()
      expect(spy).toHaveBeenCalledTimes(1)
      spy.mockRestore()

      // Code was NOT dropped on unknown, so retrying with the same code still answers.
      im.reply(`1 ${code}`)
      await im.bridge.poll()
      expect(im.r.sentTexts.at(-1)).toContain('> Pick a color?\n\nRed')
    } finally {
      im.bridge.stop()
    }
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
    const im = createIMessageRig('gen-fix-1')
    try {
      await im.r.startTurn()
      im.r.ask('ask-imsg-keep-code-1', [{ title: 'Pick a color?', options: ['Red', 'Blue'] }])
      await im.bridge.poll()

      const qReply = im.sentReplies.find((entry) => entry.id === 'prompt:ask-imsg-keep-code-1')
      const originalCode = /Reply 1 ([A-F0-9]{6}) for Red/.exec(qReply?.text ?? '')?.[1]
      expect(originalCode).toBeTruthy()

      // A blocking approval temporarily takes priority over the async question, then settles.
      im.r.setActionablePrompts([makeApprovalItem('approval-fix-1', 50)])
      await im.bridge.poll()
      expect(im.sentReplies.some((entry) => entry.id === 'prompt:approval-fix-1')).toBe(true)

      im.r.setActionablePrompts([])
      await im.r.flush()

      // Replying with the original code shown to the user must still answer the async question.
      im.reply(`1 ${originalCode}`)
      await im.bridge.poll()
      expect(im.r.sentTexts.at(-1)).toContain('> Pick a color?\n\nRed')
      expect(
        im.sentReplies.filter((entry) => entry.id === 'prompt:ask-imsg-keep-code-1')
      ).toHaveLength(1)
    } finally {
      im.bridge.stop()
    }
  })

  it('keeps blocking approvals identical to main across reconnect snapshots, turn end, and two concurrent answers', async () => {
    const r = (active = createRig())
    await r.startTurn()
    r.setActionablePrompts([makeApprovalItem('approval-blocking-1', 60)])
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

  it('does zero restart scans on watch, answers cold cloud taps, and proves a typed reply closes an open async question after restart', async () => {
    const db = new OrchestrationDb(':memory:')
    const root = mkdtempSync(join(tmpdir(), 'async-q-restart-'))
    const journalDb = await openTestAgentSessionDatabase(root)
    const link: ExternalConversationLink = {
      source: 'telegram',
      externalId: 'telegram:bot-9:chat-9:dm',
      paneKey: PANE_KEY,
      sessionId: SESSION_ID,
      agent: 'codex',
      place: 'Demo DM',
      createdAt: 1_000,
      bot: { kind: 'bot', botId: 'bot-fix-1' }
    }
    const store = makeLinkStore(link)

    // Seed a real SQLite journal as it sits on disk after a restart with one open async question.
    const openJournal = () =>
      SqlAgentSessionJournal.open({
        database: journalDb,
        identity: {
          sessionId: SESSION_ID,
          workspaceId: SCOPE.workspaceId,
          hostId: 'local',
          agent: 'codex',
          providerHandle: codexProviderHandle('thread-restart-1')
        },
        now: () => 2_000
      })
    const seeded = await openJournal()
    await seeded.appendItem(
      { provider: 'orca', clientMessageId: 'user-open-restart-1' },
      { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Ask me a shape' }] },
      { fence: 2, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    const askBody = (callId: string) => ({
      kind: 'message' as const,
      role: 'assistant' as const,
      blocks: [
        { type: 'text' as const, text: 'Second shape?\n- Triangle\n- Star' },
        {
          type: 'tool-call' as const,
          name: CODEX_ASYNC_QUESTION_TOOL,
          callId,
          input: { questions: [{ title: 'Second shape?', options: ['Triangle', 'Star'] }] }
        }
      ]
    })
    const askRow = await seeded.appendItem(
      { provider: 'orca', clientMessageId: 'ask-restart-1' },
      askBody('call-restart-1'),
      { fence: 2, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    await seeded.close()

    const pointSpy = vi.spyOn(journalDb.readers, 'point')
    let nextReply = 1
    const sent: string[] = []
    let hydratedSaved = false
    let pendingReplyTurn = false
    const conv = { source: 'telegram' as const, externalId: link.externalId }
    const makeOpener = (itemId: string, sequence: number, text: string) => ({
      itemId,
      revision: 0,
      sequence,
      observedAt: 1_000 + sequence,
      body: {
        kind: 'message' as const,
        role: 'user' as const,
        blocks: [{ type: 'text' as const, text }],
        origin: 'connector' as const,
        connectorConversation: conv
      }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test stub exercising real journalDb.readers.point and seam.send on an at-rest session.
    const chat = {
      deps: {
        store: {
          getConversation: () => ({ currentFence: 2, provider: 'codex' }),
          getRecord: () => ({ provider: 'codex' })
        },
        journalDatabase: journalDb
      },
      publishedWork: () =>
        hydratedSaved
          ? {
              actionablePrompts: [],
              activeTurnOpener: pendingReplyTurn
                ? makeOpener('user-reply-pending', 3, 'Tri')
                : null,
              asyncQuestionOpener: makeOpener('user-open-restart-1', 1, 'Ask')
            }
          : undefined,
      readStatusSummary: () =>
        hydratedSaved
          ? {
              sessionId: SESSION_ID,
              status: pendingReplyTurn ? ('working' as const) : ('idle' as const),
              awaitsAnswer: true as const,
              awaitsQuestion: {
                itemId: askRow.itemId,
                text: 'Second shape?',
                singlePick: true as const,
                options: [{ label: 'Triangle' }, { label: 'Star' }]
              }
            }
          : undefined,
      conversation: async () => ({ journal: { queuedMessages: { returned: async () => [] } } }),
      currentWork: async () => null,
      subscribeTurnCompletions: () => () => {},
      send: async (
        _scope: unknown,
        params: { body: { blocks: { type: string; text?: string }[] }; beforeRun?: () => void }
      ) => {
        params.beforeRun?.()
        const text = params.body.blocks.map((b) => b.text ?? '').join('')
        sent.push(text)
        const id = nextReply++
        const j = await openJournal()
        const row = await j.appendItem(
          { provider: 'orca', clientMessageId: `user-reply-${id}` },
          { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] },
          { fence: 2, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
        )
        await j.close()
        return makeSendResult(`cm-restart-${id}`, 2, row.cursor)
      }
    } as unknown as ConversationChat
    const host = makeTestHost(chat)
    const paneListeners = new Set<(change: AgentPaneChange) => void>()
    const seam = new ExternalConversationSeam({
      store,
      receipts: new DeliveryReceipts(() => db),
      onWorkspaceRemoved: () => () => {},
      readHookRow: () => (pendingReplyTurn ? makeHookRow('working', 2_100) : null),
      onAgentPaneChange: (fn) => (paneListeners.add(fn), () => paneListeners.delete(fn)),
      promptsAudience: () => true
    })
    try {
      // 1) Watch after restart does zero point reads and posts no card on idle hydration OR when a
      //    typed reply opens a new turn before the pending user message clears the old question.
      const seen: ConversationEvent[] = []
      const unwatch = seam.watch(asLocalBridge(host), (e) => e.kind !== 'snapshot' && seen.push(e))
      hydratedSaved = true
      const firePane = () =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ConversationEvents reads only paneKey.
        paneListeners.forEach((fn) => fn({ paneKey: PANE_KEY } as AgentPaneChange))
      firePane()
      pendingReplyTurn = true
      firePane()
      pendingReplyTurn = false
      hydratedSaved = false
      await Promise.resolve()
      expect(pointSpy).not.toHaveBeenCalled()
      expect(seen.filter((e) => e.kind === 'prompt')).toEqual([])
      unwatch()

      // 2) Tapping the old pre-restart card performs one point read and confirms it is still open.
      expect(await seam.openAsyncQuestion(host, conv)).toEqual({
        itemId: askRow.itemId,
        text: 'Second shape?'
      })
      expect(pointSpy).toHaveBeenCalledTimes(1)

      // 3) A typed reply after restart delivers to the agent and closes the open question in SQLite.
      expect(await seam.send(host, conv, 'typed-after-1', { text: 'Triangle' })).toEqual({
        outcome: 'accepted'
      })
      expect(sent).toEqual(['Triangle'])
      expect(await seam.openAsyncQuestion(host, conv)).toBeNull()

      // 4) Re-seed a fresh open question and confirm cold Slack/Discord button answer still works.
      const j2 = await openJournal()
      const ask2 = await j2.appendItem(
        { provider: 'orca', clientMessageId: 'ask-restart-2' },
        askBody('call-restart-2'),
        { fence: 2, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
      await j2.close()
      expect(await seam.answer(host, conv, ask2.itemId, '1')).toEqual({ outcome: 'accepted' })
      expect(sent.at(-1)).toBe('> Second shape?\n\nTriangle')
    } finally {
      seam.dispose('connectors_disabled')
      await closeTestAgentSessionDatabase(root)
      rmSync(root, { recursive: true, force: true })
      db.close()
    }
  })
})
