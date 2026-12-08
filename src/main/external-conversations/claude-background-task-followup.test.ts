import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentPaneChange } from '../agent-hooks/observations/agent-transition-detector'
import type { AgentStatusIpcPayload } from '../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody,
  type AgentJournalMessageItem,
  type AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalItemIdentity } from '../../shared/agent-session/journal/agent-session-journal-identity'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { readAgentJournalTurn } from '../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { agentSessionSendBodyFingerprint } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import { createClaudeJournalTranslator } from '../claude/structured/journal/claude-structured-journal-translation'
import type { ClaudeJournalSnapshot } from '../claude/subagents/claude-subagent-journaled-identities'
import { ensureAgentSessionAttachmentClaimTables } from '../native-chat/agent-session-attachments/agent-session-attachment-claims'
import { migrateJournalDomainSchema } from '../native-chat/agent-session-journal/journal-domain-schema'
import { applyJournalDomainSubmission } from '../native-chat/agent-session-journal/journal-domain-submission-admission'
import { runJournalSqlCommand } from '../native-chat/agent-session-journal/journal-sql-command-dispatch'
import { readJournalSqlPoint } from '../native-chat/agent-session-journal/journal-sql-point-read'
import { journalSqlReads } from '../native-chat/agent-session-journal/journal-sql-reads'
import type { JournalObserverResult } from '../native-chat/agent-session-journal/journal-observer-read'
import type { JournalItemAppendOptions } from '../native-chat/agent-session-journal/journal-store-contracts'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import Database from '../sqlite/sync-database'
import { connectorPostAttempts } from './connector-post-attempts'
import { chatPaneKey, type ConversationChat } from './external-conversation-chat'
import { DeliveryReceipts } from './external-conversation-delivery-receipts'
import type { ConversationEvent } from './external-conversation-events'
import type { ExternalConversationHost } from './external-conversation-host'
import type { ExternalConversationLinkStore } from './external-conversation-links'
import { ExternalConversationSeam } from './external-conversation-seam'

type TurnCompletionEmit = Parameters<ConversationChat['subscribeTurnCompletions']>[0]['emit']

const FOLDER_ID = 'example-bg-workspace'
const WORKTREE_ID = folderWorkspaceKey(FOLDER_ID)
const CLAUDE_SESSION = 'claude-session-example-1'
const THREAD = {
  source: 'slack' as const,
  externalId: 'T0EXAMPLE:C0EXAMPLE:1700000100.000100:U0EXAMPLE'
}
const NOW = 1_700_000_200_000
const flushMicrotasks = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

const slackOpenerBody = (deliveryId: string, text: string): AgentJournalMessageItem => ({
  kind: 'message',
  role: 'user',
  origin: 'connector',
  connectorConversation: THREAD,
  connectorDelivery: { account: 'acct-example', conversation: THREAD, deliveryId },
  blocks: [{ type: 'text', text }]
})
const localOpenerBody = (text: string): AgentJournalMessageItem => ({
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text }]
})
const assistantTextFrame = (uuid: string, text: string) => ({
  type: 'assistant',
  uuid,
  message: { role: 'assistant', content: [{ type: 'text', text }] }
})
const bgBashFrame = (uuid: string, toolUseId: string, command = 'pnpm test') => ({
  type: 'assistant',
  uuid,
  message: {
    role: 'assistant',
    content: [
      { type: 'tool_use', id: toolUseId, name: 'Bash', input: { command, run_in_background: true } }
    ]
  }
})
const taskStartedFrame = (taskId: string, toolUseId: string) => ({
  type: 'system',
  subtype: 'task_started',
  task_id: taskId,
  tool_use_id: toolUseId,
  task_type: 'local_bash',
  is_backgrounded: true,
  description: 'Background command',
  uuid: `started-${taskId}`
})
const taskNotificationFrame = (uuid: string, taskId: string, toolUseId?: string) => ({
  type: 'system',
  subtype: 'task_notification',
  task_id: taskId,
  ...(toolUseId ? { tool_use_id: toolUseId } : {}),
  status: 'completed',
  summary: 'Task done',
  uuid
})
const resultFrame = (uuid: string, result: string) => ({
  type: 'result',
  subtype: 'success',
  uuid,
  result
})

const cleanups: (() => void)[] = []
afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.()
  }
})

let nextSessionCounter = 100

async function createRealHarness(options?: { botKind?: 'bot' | 'bot-chat' }) {
  nextSessionCounter += 1
  const sessionId = testOrcaSessionId(String(nextSessionCounter).padStart(8, '0'))
  const paneKey = chatPaneKey(sessionId)
  const dir = mkdtempSync(join(tmpdir(), 'claude-bg-followup-'))
  const db = new Database(join(dir, 'journal.sqlite'))
  const orchDb = new OrchestrationDb(join(dir, 'orch.sqlite'))
  migrateJournalDomainSchema(db)
  ensureAgentSessionAttachmentClaimTables(db)
  const epoch = 'e1'
  const target = { sessionId, epoch, ownerToken: 'owner-1' }
  const identity = {
    sessionId,
    workspaceId: WORKTREE_ID,
    hostId: LOCAL_EXECUTION_HOST_ID,
    agent: 'claude' as const,
    providerHandle: null
  }
  db.prepare(
    `INSERT INTO journal_chat_state(workspace_id,session_id,epoch,last_sequence,highest_fence) VALUES(?,?,?,0,1)`
  ).run(WORKTREE_ID, sessionId, epoch)

  const reads = journalSqlReads({ point: async (req) => readJournalSqlPoint(db, req) }, sessionId)
  let pendingWrites: Promise<unknown> = Promise.resolve()

  const runTx = <T>(fn: () => T): T => {
    db.exec('BEGIN IMMEDIATE')
    try {
      const value = fn()
      db.exec('COMMIT')
      return value
    } catch (error) {
      if (db.isTransaction) {
        db.exec('ROLLBACK')
      }
      throw error
    }
  }
  const writeItem = (
    itemIdentity: AgentJournalItemIdentity,
    body: AgentJournalItemBody,
    writeOptions?: Partial<JournalItemAppendOptions>
  ) => {
    const at = typeof writeOptions?.observedAt === 'number' ? writeOptions.observedAt : NOW
    pendingWrites = pendingWrites.then(async () => {
      await runTx(() =>
        runJournalSqlCommand(
          db,
          dir,
          {
            target,
            savedAt: at,
            operation: {
              kind: 'item',
              identity: itemIdentity,
              body,
              options: {
                turnScope: AGENT_JOURNAL_THREAD_SCOPE,
                ...writeOptions,
                fence: 1,
                observedAt: at
              }
            }
          },
          at
        )
      )
    })
  }

  let currentRow: AgentStatusIpcPayload | null = null
  let latestWork: JournalObserverResult['work'] | undefined
  let latestContextCursor = { epoch: `${epoch}:0`, sequence: 0 }
  const paneListeners = new Set<(change: AgentPaneChange) => void>()
  const completionListeners = new Set<TurnCompletionEmit>()

  const refreshWork = async () => {
    const result = readJournalSqlPoint(db, {
      sessionId,
      operation: {
        kind: 'work',
        input: {
          operation: { kind: 'state' },
          authority: {
            handle: 'test-handle',
            record: {
              currentFence: 1,
              ownerObservation: { claimStatus: 'live', handoffStage: null, unreconciled: false }
            },
            child: { fence: 1 },
            handingOver: [],
            continuingUnadmitted: [],
            finalizing: [],
            openedThrough: { epoch, sequence: 0 },
            operationalRevision: 1
          }
        }
      }
    })
    if (result.kind === 'work' && result.answer.result.kind === 'state') {
      latestWork = result.answer.result.state
      latestContextCursor = result.answer.cursor
    }
    return latestWork
  }

  const link: ExternalConversationLink = {
    ...THREAD,
    sessionId,
    agent: 'claude',
    paneKey,
    bot: { kind: options?.botKind ?? 'bot', botId: 'agent-example' },
    place: '#example-channel',
    createdAt: NOW - 10_000
  }
  let folderRecord: { id: string; externalConversations?: ExternalConversationLink[] } = {
    id: FOLDER_ID,
    externalConversations: [link]
  }
  const store: ExternalConversationLinkStore = {
    getWorktreeMeta: () => undefined,
    setWorktreeMeta: () => {},
    getRepos: () => [],
    getAllWorktreeMeta: () => ({}),
    getFolderWorkspaces: () => [folderRecord],
    getFolderWorkspace: (id) => (id === FOLDER_ID ? folderRecord : undefined),
    updateFolderWorkspace: (id, patch) => {
      if (id === FOLDER_ID) {
        folderRecord = { ...folderRecord, ...patch }
      }
    }
  }

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test chat host exposes only the methods ExternalConversationSeam reads.
  const chat = {
    publishedWork: (id: string) => (id === sessionId ? latestWork : undefined),
    subscribeTurnCompletions: (sub: { emit: TurnCompletionEmit }) => {
      completionListeners.add(sub.emit)
      return () => completionListeners.delete(sub.emit)
    },
    observeJournalPublications: () => () => {},
    journalReads: async () => reads
  } as unknown as ConversationChat

  const host: ExternalConversationHost = {
    chat: { current: () => chat, ensure: async () => chat, onChanged: () => () => {} },
    bots: {
      refusal: () => null,
      open: async () => ({ worktreeId: WORKTREE_ID, sessionId, agent: 'claude' }),
      workLinks: async () => []
    },
    workers: { read: async () => new Map() }
  }

  let translator: ReturnType<typeof createClaudeJournalTranslator>
  let seam: ExternalConversationSeam
  let release: () => void = () => {}
  let events: ConversationEvent[] = []

  async function bootTranslatorAndSeam() {
    await pendingWrites
    translator?.dispose()
    release()
    seam?.dispose('connectors_disabled')
    events = []
    const snapshot: ClaudeJournalSnapshot = await reads.claudeSnapshot()
    translator = createClaudeJournalTranslator({
      sink: {
        appendItem: (id, body, opts) => writeItem(id, body, opts),
        appendTombstone: () => {},
        publish: () => {},
        journalSnapshot: () => snapshot
      }
    })
    seam = new ExternalConversationSeam({
      store,
      receipts: new DeliveryReceipts(() => orchDb),
      onWorkspaceRemoved: () => () => {},
      readHookRow: (key) => (key === paneKey ? currentRow : null),
      onAgentPaneChange: (listener) => {
        paneListeners.add(listener)
        return () => paneListeners.delete(listener)
      },
      actsForOf: () => 'owner',
      promptsAudience: () => true
    })
    release = seam.watch(host, (event) => {
      if (event.kind !== 'snapshot') {
        events.push(event)
      }
    })
  }

  await bootTranslatorAndSeam()
  cleanups.push(() => {
    translator?.dispose()
    release()
    seam?.dispose('connectors_disabled')
    orchDb.close()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })

  function admitUserMessage(clientMessageId: string, body: AgentJournalMessageItem, at: number) {
    runTx(() =>
      applyJournalDomainSubmission(
        db,
        dir,
        target,
        {
          kind: 'submission',
          input: {
            clientMessageId,
            body,
            payloadFingerprint: agentSessionSendBodyFingerprint(sessionId, body),
            fence: 1,
            handoverRecorded: true,
            origin: 'client',
            source: { kind: 'user' }
          }
        },
        { identity },
        at
      )
    )
    return agentJournalSubmissionKey(clientMessageId)
  }

  async function acceptUserDispatch(clientMessageId: string, uuid: string, at: number) {
    await pendingWrites
    await runTx(() =>
      runJournalSqlCommand(
        db,
        dir,
        {
          target,
          savedAt: at,
          operation: {
            kind: 'dispatch',
            input: {
              clientMessageId,
              state: 'accepted',
              providerIdentity: { provider: 'claude', sessionId: CLAUDE_SESSION, uuid },
              fence: 1
            }
          }
        },
        at
      )
    )
  }

  function frame(
    observedAt: number,
    message: Record<string, unknown>,
    extra?: {
      startsTurn?: true
      clientMessageId?: string
      startedSend?: { clientMessageId: string; requestedAt: number }
    }
  ) {
    translator.handle({
      type: 'message',
      sessionId,
      observedAt,
      message: { session_id: CLAUDE_SESSION, parent_tool_use_id: null, ...message },
      ...extra
    })
  }

  const pushStatus = (state: 'working' | 'done', at: number) => {
    currentRow = {
      paneKey,
      state,
      prompt: '',
      connectionId: null,
      receivedAt: at,
      stateStartedAt: at,
      structuredHost: 'owned'
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ConversationEvents reads only paneKey.
    paneListeners.forEach((listener) => listener({ paneKey } as AgentPaneChange))
  }

  async function notifyWorking(at: number) {
    await pendingWrites
    await refreshWork()
    pushStatus('working', at)
  }

  async function finishTurn(turnId: string, at: number) {
    await pendingWrites
    await refreshWork()
    pushStatus('done', at)
    completionListeners.forEach((emit) =>
      emit({
        type: 'completion',
        completion: {
          sessionId,
          scope: {
            executionHostId: LOCAL_EXECUTION_HOST_ID,
            wslDistro: null,
            workspaceId: WORKTREE_ID,
            workspaceKind: 'folder'
          },
          turnId,
          outcome: 'success',
          completedAt: at,
          journalCursor: { ...latestContextCursor }
        }
      })
    )
    for (let i = 0; i < 6; i += 1) {
      await flushMicrotasks()
    }
  }

  async function startBackgroundTaskTurn(input: {
    clientMessageId: string
    body: AgentJournalMessageItem
    userUuid: string
    toolUseId: string
    taskId: string
    replyText: string
    at: number
  }) {
    admitUserMessage(input.clientMessageId, input.body, input.at)
    await acceptUserDispatch(input.clientMessageId, input.userUuid, input.at + 5)
    frame(input.at, { type: 'system', subtype: 'init', uuid: `init-${input.userUuid}` })
    frame(
      input.at + 10,
      {
        type: 'user',
        uuid: input.userUuid,
        message: { role: 'user', content: [{ type: 'text', text: 'start background work' }] }
      },
      {
        startsTurn: true,
        clientMessageId: input.clientMessageId,
        startedSend: { clientMessageId: input.clientMessageId, requestedAt: input.at }
      }
    )
    await notifyWorking(input.at + 10)
    frame(input.at + 20, bgBashFrame(`a-${input.userUuid}`, input.toolUseId))
    frame(input.at + 30, taskStartedFrame(input.taskId, input.toolUseId))
    frame(input.at + 40, assistantTextFrame(`a-${input.userUuid}-reply`, input.replyText))
    frame(input.at + 50, resultFrame(`r-${input.userUuid}`, input.replyText))
    await finishTurn(input.userUuid, input.at + 50)
    return (await readTurnRow(input.userUuid))!.itemId
  }

  async function readTurnRow(turnId: string): Promise<AgentJournalRenderItem | undefined> {
    await pendingWrites
    const window = await reads.operationWindow({
      turnIds: [turnId],
      itemIds: [turnId],
      anchorsOnly: true,
      withoutToolOutput: true
    })
    return window.snapshot.items.find((item) => readAgentJournalTurn(item.body)?.turnId === turnId)
  }

  return {
    paneKey,
    frame,
    admitUserMessage,
    acceptUserDispatch,
    notifyWorking,
    finishTurn,
    startBackgroundTaskTurn,
    readTurnRow,
    refreshWork,
    bootTranslatorAndSeam,
    events: () => [...events],
    clearEvents: () => {
      events = []
    },
    postedReplies: () =>
      events
        .filter(
          (event): event is Extract<ConversationEvent, { kind: 'turn-ended' }> =>
            event.kind === 'turn-ended' && typeof event.lastAssistantMessage === 'string'
        )
        .map((event) => ({
          origin: event.origin,
          externalId: event.conversation.externalId,
          message: event.lastAssistantMessage!
        }))
  }
}

describe('Claude background task follow-up routing (PR 1: shared provenance + Slack)', () => {
  it('1. idle follow-up posts to the same Slack thread and exposes activeTurnOriginOpener', async () => {
    const h = await createRealHarness()
    const turn1ItemId = await h.startBackgroundTaskTurn({
      clientMessageId: 'msg-slack-1',
      body: slackOpenerBody('del-1', 'Run the test suite'),
      userUuid: 'u-turn-1',
      toolUseId: 'toolu_bg_1',
      taskId: 'bg_task_1',
      replyText: 'Started tests in background, still running.',
      at: NOW
    })
    h.clearEvents()

    h.frame(NOW + 5_000, taskNotificationFrame('wake-turn-2', 'bg_task_1', 'toolu_bg_1'))
    await h.notifyWorking(NOW + 5_000)
    expect((await h.refreshWork())?.activeTurnOriginOpener?.itemId).toBe(
      agentJournalSubmissionKey('msg-slack-1')
    )
    h.frame(NOW + 5_100, assistantTextFrame('a-turn-2', 'All 42 tests passed.'))
    h.frame(NOW + 5_200, resultFrame('r-turn-2', 'All 42 tests passed.'))
    await h.finishTurn('wake-turn-2', NOW + 5_200)

    expect(readAgentJournalTurn((await h.readTurnRow('wake-turn-2'))?.body)?.originTurnItemId).toBe(
      turn1ItemId
    )
    expect(h.postedReplies()).toEqual([
      { origin: 'delivery', externalId: THREAD.externalId, message: 'All 42 tests passed.' }
    ])
  })

  it('2. busy fold-in while another turn is running stays untagged and does not post to Slack', async () => {
    const h = await createRealHarness()
    await h.startBackgroundTaskTurn({
      clientMessageId: 'msg-slack-busy',
      body: slackOpenerBody('del-busy', 'Kick off background job'),
      userUuid: 'u-busy-1',
      toolUseId: 'toolu_busy_1',
      taskId: 'bg_busy_1',
      replyText: 'Running in background.',
      at: NOW
    })
    h.clearEvents()

    h.admitUserMessage('msg-local-busy', localOpenerBody('Private Orca question'), NOW + 2_000)
    await h.acceptUserDispatch('msg-local-busy', 'u-local-busy', NOW + 2_005)
    h.frame(
      NOW + 2_010,
      {
        type: 'user',
        uuid: 'u-local-busy',
        message: { role: 'user', content: [{ type: 'text', text: 'Private Orca question' }] }
      },
      {
        startsTurn: true,
        clientMessageId: 'msg-local-busy',
        startedSend: { clientMessageId: 'msg-local-busy', requestedAt: NOW + 2_000 }
      }
    )
    await h.notifyWorking(NOW + 2_010)
    h.frame(NOW + 2_100, taskNotificationFrame('wake-busy-ignored', 'bg_busy_1', 'toolu_busy_1'))
    h.frame(NOW + 2_200, assistantTextFrame('a-local-busy', 'Local answer plus folded task.'))
    h.frame(NOW + 2_300, resultFrame('r-local-busy', 'Local answer plus folded task.'))
    await h.finishTurn('u-local-busy', NOW + 2_300)

    expect(
      readAgentJournalTurn((await h.readTurnRow('u-local-busy'))?.body)?.originTurnItemId
    ).toBeUndefined()
    expect(h.postedReplies()).toEqual([])
  })

  it('3. chained background tasks follow back to the first request and post to its Slack thread', async () => {
    const h = await createRealHarness()
    const turn1ItemId = await h.startBackgroundTaskTurn({
      clientMessageId: 'msg-slack-chain',
      body: slackOpenerBody('del-chain', 'Run stage 1 then stage 2'),
      userUuid: 'u-chain-1',
      toolUseId: 'toolu_chain_1',
      taskId: 'bg_chain_1',
      replyText: 'Stage 1 started.',
      at: NOW
    })
    h.clearEvents()

    h.frame(NOW + 5_000, taskNotificationFrame('wake-chain-2', 'bg_chain_1', 'toolu_chain_1'))
    await h.notifyWorking(NOW + 5_000)
    h.frame(NOW + 5_100, bgBashFrame('a-chain-2-tool', 'toolu_chain_2', 'pnpm verify'))
    h.frame(NOW + 5_150, taskStartedFrame('bg_chain_2', 'toolu_chain_2'))
    h.frame(NOW + 5_200, assistantTextFrame('a-chain-2-text', 'Stage 1 done, running stage 2.'))
    h.frame(NOW + 5_300, resultFrame('r-chain-2', 'Stage 1 done, running stage 2.'))
    await h.finishTurn('wake-chain-2', NOW + 5_300)
    h.clearEvents()

    h.frame(NOW + 10_000, taskNotificationFrame('wake-chain-3', 'bg_chain_2', 'toolu_chain_2'))
    await h.notifyWorking(NOW + 10_000)
    h.frame(NOW + 10_100, assistantTextFrame('a-chain-3', 'Stage 2 verified: ready to ship.'))
    h.frame(NOW + 10_200, resultFrame('r-chain-3', 'Stage 2 verified: ready to ship.'))
    await h.finishTurn('wake-chain-3', NOW + 10_200)

    expect(
      readAgentJournalTurn((await h.readTurnRow('wake-chain-3'))?.body)?.originTurnItemId
    ).toBe(turn1ItemId)
    expect(h.postedReplies()).toEqual([
      {
        origin: 'delivery',
        externalId: THREAD.externalId,
        message: 'Stage 2 verified: ready to ship.'
      }
    ])
  })

  it('4. empty follow-up turn never re-posts Turn 1 earlier prose', async () => {
    const h = await createRealHarness()
    await h.startBackgroundTaskTurn({
      clientMessageId: 'msg-slack-empty',
      body: slackOpenerBody('del-empty', 'Start background check'),
      userUuid: 'u-empty-1',
      toolUseId: 'toolu_empty_1',
      taskId: 'bg_empty_1',
      replyText: 'Still running in background.',
      at: NOW
    })
    h.clearEvents()

    h.frame(NOW + 5_000, taskNotificationFrame('wake-empty-2', 'bg_empty_1', 'toolu_empty_1'))
    await h.notifyWorking(NOW + 5_000)
    h.frame(NOW + 5_100, resultFrame('r-empty-2', ''))
    await h.finishTurn('wake-empty-2', NOW + 5_100)

    expect(h.postedReplies()).toEqual([])
    expect(
      h.events().filter((event) => event.kind === 'turn-ended' && event.origin === 'delivery')
    ).toHaveLength(1)
  })

  it('5. bot reply during the follow-up turn suppresses trailing prose (no double post)', async () => {
    const h = await createRealHarness()
    await h.startBackgroundTaskTurn({
      clientMessageId: 'msg-slack-dedup',
      body: slackOpenerBody('del-dedup', 'Check deploy status'),
      userUuid: 'u-dedup-1',
      toolUseId: 'toolu_dedup_1',
      taskId: 'bg_dedup_1',
      replyText: 'Checking deploy in background.',
      at: NOW
    })
    h.clearEvents()

    h.frame(NOW + 5_000, taskNotificationFrame('wake-dedup-2', 'bg_dedup_1', 'toolu_dedup_1'))
    await h.notifyWorking(NOW + 5_000)
    connectorPostAttempts.attempted(h.paneKey, 'reply-attempt-1', THREAD.externalId)
    h.frame(NOW + 5_100, assistantTextFrame('a-dedup-2', 'I already posted the deploy update.'))
    h.frame(NOW + 5_200, resultFrame('r-dedup-2', 'I already posted the deploy update.'))
    await h.finishTurn('wake-dedup-2', Date.now() + 1_000)

    expect(h.postedReplies()).toEqual([])
    expect(
      h.events().filter((event) => event.kind === 'turn-ended' && event.origin === 'delivery')
    ).toHaveLength(1)
  })

  it('6. restart keeps the link from SQLite durable rows and untagged turns stay local', async () => {
    const h = await createRealHarness()
    const turn1ItemId = await h.startBackgroundTaskTurn({
      clientMessageId: 'msg-slack-restart',
      body: slackOpenerBody('del-restart', 'Run long build'),
      userUuid: 'u-restart-1',
      toolUseId: 'toolu_restart_1',
      taskId: 'bg_restart_1',
      replyText: 'Build started in background.',
      at: NOW
    })
    await h.bootTranslatorAndSeam()

    h.frame(NOW + 10_000, taskNotificationFrame('wake-restart-2', 'bg_restart_1'))
    await h.notifyWorking(NOW + 10_000)
    h.frame(
      NOW + 10_100,
      assistantTextFrame('a-restart-2', 'Build finished cleanly after restart.')
    )
    h.frame(NOW + 10_200, resultFrame('r-restart-2', 'Build finished cleanly after restart.'))
    await h.finishTurn('wake-restart-2', NOW + 10_200)

    expect(
      readAgentJournalTurn((await h.readTurnRow('wake-restart-2'))?.body)?.originTurnItemId
    ).toBe(turn1ItemId)
    expect(h.postedReplies()).toEqual([
      {
        origin: 'delivery',
        externalId: THREAD.externalId,
        message: 'Build finished cleanly after restart.'
      }
    ])

    h.clearEvents()
    h.frame(NOW + 20_000, assistantTextFrame('a-untagged-3', 'Untagged autonomous note.'))
    h.frame(NOW + 20_100, resultFrame('r-untagged-3', 'Untagged autonomous note.'))
    await h.finishTurn('a-untagged-3', NOW + 20_100)
    expect(h.postedReplies()).toEqual([])
  })

  it('7. Home (bot-chat) and Orca-started turns in a Slack chat stay unchanged', async () => {
    const home = await createRealHarness({ botKind: 'bot-chat' })
    await home.startBackgroundTaskTurn({
      clientMessageId: 'msg-home-1',
      body: slackOpenerBody('del-home', 'Home background check'),
      userUuid: 'u-home-1',
      toolUseId: 'toolu_home_1',
      taskId: 'bg_home_1',
      replyText: 'Running in Home chat.',
      at: NOW
    })
    home.clearEvents()
    home.frame(NOW + 5_000, taskNotificationFrame('wake-home-2', 'bg_home_1', 'toolu_home_1'))
    await home.notifyWorking(NOW + 5_000)
    home.frame(NOW + 5_100, assistantTextFrame('a-home-2', 'Home background result.'))
    home.frame(NOW + 5_200, resultFrame('r-home-2', 'Home background result.'))
    await home.finishTurn('wake-home-2', NOW + 5_200)
    expect(home.postedReplies()).toEqual([])

    const slack = await createRealHarness({ botKind: 'bot' })
    await slack.startBackgroundTaskTurn({
      clientMessageId: 'msg-local-only',
      body: localOpenerBody('Local Orca background task'),
      userUuid: 'u-local-1',
      toolUseId: 'toolu_local_1',
      taskId: 'bg_local_1',
      replyText: 'Started local task.',
      at: NOW
    })
    slack.clearEvents()
    slack.frame(NOW + 5_000, taskNotificationFrame('wake-local-2', 'bg_local_1', 'toolu_local_1'))
    await slack.notifyWorking(NOW + 5_000)
    slack.frame(NOW + 5_100, assistantTextFrame('a-local-2', 'Private local result.'))
    slack.frame(NOW + 5_200, resultFrame('r-local-2', 'Private local result.'))
    await slack.finishTurn('wake-local-2', NOW + 5_200)
    expect(slack.postedReplies()).toEqual([])
  })
})
