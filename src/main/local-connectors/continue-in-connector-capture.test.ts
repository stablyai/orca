// Regression tests for mid-handoff turn capture scoping, retry retention, and Lark mirror refusal reporting.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import type { Bot } from '../../shared/bot-types'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { makeTestBot } from '../../shared/bots/core/bot.test-fixture'
import { chatPaneKey } from '../external-conversations/external-conversation-chat'
import type { ExternalConversationLinkStore } from '../external-conversations/external-conversation-links'
import { larkContinueInConnectorAdapter } from '../lark/lark-continue-in-connector'
import { createLarkConversationMirror } from '../lark/lark-mirror'
import {
  holdPendingLarkContinuation,
  waitPendingLarkContinuation
} from '../lark/lark-continue-owner'
import { openOrReuseLarkContainer } from '../lark/lark-topic-turn'
import { LarkApiError } from '../lark/lark-rest-client'
import { LarkStateStore } from '../lark/lark-state-store'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  continueNativeChatInConnector,
  registerContinueInConnectorAdapter
} from './continue-in-connector'
import {
  enqueueCapturedSessionTurnReply,
  enqueueCapturedTurnRetry,
  flushCapturedTurnRetries,
  watchSessionTurnCompletion
} from './continue-in-connector-capture'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: valid UUID v4 literal for test OrcaSessionId.
const SESSION_ID = '66666666-6666-4666-8666-666666666666' as OrcaSessionId
const FEISHU_APP_ID = 'cli_a1b2c3d4e5f60001'
const OWNER_OPEN_ID = 'ou_owner_capture_01'

function makeMemoryStore(folderId: string): ExternalConversationLinkStore {
  const folder: {
    id: string
    name: string
    path: string
    externalConversations: ExternalConversationLink[]
  } = { id: folderId, name: 'bot-home', path: '/tmp/bot-home', externalConversations: [] }
  const store = {
    getRepos: () => [],
    getAllWorktreeMeta: () => ({}),
    getWorktreeMeta: () => undefined,
    getFolderWorkspace: (id: string) => (id === folder.id ? folder : undefined),
    getFolderWorkspaces: () => [folder],
    getWorktrees: () => [],
    updateFolderWorkspace: (
      _id: string,
      patch: { externalConversations?: ExternalConversationLink[] }
    ) => {
      if (patch.externalConversations !== undefined) {
        folder.externalConversations = [...patch.externalConversations]
      }
    },
    updateWorktree: () => {},
    setWorktreeMeta: () => {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal in-memory link store for capture retry test.
  return store as unknown as ExternalConversationLinkStore
}

describe('continue-in-connector capture & Lark mirror edge invariants', () => {
  let unregisterLark: (() => void) | undefined

  beforeEach(() => {
    unregisterLark = registerContinueInConnectorAdapter(larkContinueInConnectorAdapter)
  })

  afterEach(() => {
    unregisterLark?.()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reset global host slot between tests.
    setStructuredAgentSessionHost(null as never)
  })

  it('retains a failed mid-handoff capture in the retry queue and drains it on recovery', async () => {
    const bot: Bot = makeTestBot({
      id: 'bot_retry',
      name: 'Atlas',
      folderWorkspaceId: 'folder_retry',
      larkApps: [{ appId: FEISHU_APP_ID, region: 'feishu', botName: 'Atlas' }]
    })
    const store = makeMemoryStore(bot.folderWorkspaceId)
    const abort = new AbortController()
    const seam = { signal: abort.signal, attachExistingLink: vi.fn() }
    const events: string[] = []
    let emitCompletion:
      | ((c: { sessionId: string; turnId: string; completedAt: number }) => void)
      | null = null
    const fakeLarkHost = {
      ownerPlace: async () => ({
        externalId: `${FEISHU_APP_ID}:open_id:${OWNER_OPEN_ID}`,
        lastUsedAt: 100
      }),
      getRestClient: () => ({
        sendMessage: async () => ({ messageId: 'om_retry_1', chatId: 'oc_dm_1' }),
        replyMessage: async () => {
          emitCompletion?.({ sessionId: SESSION_ID, turnId: 'turn_retry_1', completedAt: 60_000 })
          return { messageId: 'om_retry_open_1', threadId: 'omt_retry_1' }
        },
        deleteMessage: vi.fn(async () => {})
      }),
      wsManager: { getConnectionState: () => 'connected' as const },
      stateStore: new LarkStateStore(':memory:'),
      bridge: { startWatching: vi.fn() },
      repliesFilled: vi.fn(() => {
        events.push('repliesFilled')
      })
    }

    let attempts = 0
    const runtime = {
      store,
      getSeam: () => seam,
      larkHost: fakeLarkHost,
      watchTurnCompletion: (
        _ids: readonly string[],
        onCompleted: (c: { sessionId: string; turnId: string; completedAt: number }) => void
      ) => {
        emitCompletion = onCompleted
        return () => {
          emitCompletion = null
        }
      },
      enqueueCapturedTurnReply: async () => {
        attempts += 1
        if (attempts === 1) {
          throw new Error('sqlite_busy')
        }
        events.push('enqueued_on_retry')
        return true
      }
    }

    const first = await continueNativeChatInConnector(runtime, {
      bot,
      sessionId: SESSION_ID,
      agent: 'claude',
      channel: 'lark'
    })
    expect(first.status).toBe('continued')
    expect(attempts).toBe(1)

    // Disposing the seam before retry succeeds must retain the unsaved capture across seam restart.
    abort.abort()
    const restartedAbort = new AbortController()
    const restartedRuntime = {
      ...runtime,
      getSeam: () => ({ signal: restartedAbort.signal, attachExistingLink: vi.fn() })
    }

    const second = await continueNativeChatInConnector(restartedRuntime, {
      bot,
      sessionId: SESSION_ID,
      agent: 'claude',
      channel: 'lark'
    })
    expect(second.status).toBe('already_linked')
    expect(attempts).toBe(2)
    expect(events).toEqual(['repliesFilled', 'enqueued_on_retry', 'repliesFilled'])

    // Dropping a link cancels its queued retry, and concurrent filtered flushes attempt their own target before resolving.
    let releaseFirstFlush!: () => void
    const firstFlushGate = new Promise<void>((resolve) => {
      releaseFirstFlush = resolve
    })
    const persisted: string[] = []
    let unlinkedCalls = 0
    const linkA: ExternalConversationLink = {
      source: 'lark',
      externalId: `${FEISHU_APP_ID}:omt_a`,
      sessionId: SESSION_ID,
      agent: 'claude',
      paneKey: chatPaneKey(SESSION_ID),
      bot: { kind: 'bot', botId: bot.id },
      createdAt: 1000
    }
    const linkB: ExternalConversationLink = { ...linkA, externalId: `${FEISHU_APP_ID}:omt_b` }
    const linkRemoved: ExternalConversationLink = {
      ...linkA,
      externalId: `${FEISHU_APP_ID}:omt_removed`
    }
    let removedStillLinked = true
    enqueueCapturedTurnRetry({
      link: linkA,
      completion: { sessionId: SESSION_ID, turnId: 'turn_a', completedAt: 1 },
      isStillLinked: () => true,
      persist: async () => {
        await firstFlushGate
        persisted.push('a')
        return true
      },
      signal: restartedAbort.signal
    })
    enqueueCapturedTurnRetry({
      link: linkB,
      completion: { sessionId: SESSION_ID, turnId: 'turn_b', completedAt: 2 },
      isStillLinked: () => true,
      persist: async () => {
        persisted.push('b')
        return true
      },
      signal: restartedAbort.signal
    })
    enqueueCapturedTurnRetry({
      link: linkRemoved,
      completion: { sessionId: SESSION_ID, turnId: 'turn_removed', completedAt: 3 },
      isStillLinked: () => removedStillLinked,
      persist: async () => {
        unlinkedCalls += 1
        return true
      },
      signal: restartedAbort.signal
    })
    removedStillLinked = false
    const flushA = flushCapturedTurnRetries(linkA.externalId, restartedAbort.signal)
    const flushB = flushCapturedTurnRetries(linkB.externalId, restartedAbort.signal)
    const flushRemoved = flushCapturedTurnRetries(linkRemoved.externalId, restartedAbort.signal)
    releaseFirstFlush()
    await Promise.all([flushA, flushB, flushRemoved])
    expect(persisted).toEqual(['a', 'b'])
    expect(unlinkedCalls).toBe(0)
    restartedAbort.abort()
  })

  it('bounds captured turn extraction to the completed turn only', async () => {
    const enqueuedRows: { prose: string; deliveryId: string }[] = []
    let capturedAnchors: Record<string, unknown> | null = null
    setStructuredAgentSessionHost(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal fake structured session host for turn-scoping test.
      {
        deps: {
          store: {
            connectorReplies: () => ({
              enqueueFilled: async (entry: { prose: string; deliveryId: string }) => {
                enqueuedRows.push(entry)
                return true
              }
            })
          }
        },
        journalReads: async () => ({
          operationWindow: async (anchors: Record<string, unknown>) => {
            capturedAnchors = anchors
            return {
              snapshot: {
                cursor: { epoch: 1, sequence: 5 },
                submissions: [],
                items: [
                  {
                    itemId: 'turn-row:turn_A',
                    sequence: 1,
                    body: {
                      kind: 'status',
                      turnLifecycle: { turnId: 'turn_A', startedAt: 10_000, outcome: 'success' }
                    }
                  },
                  {
                    itemId: 'msg:turn_A',
                    sequence: 2,
                    turnScope: { kind: 'turn', turnItemId: 'turn-row:turn_A' },
                    body: {
                      kind: 'message',
                      role: 'assistant',
                      blocks: [{ type: 'text', text: 'Earlier turn A reply' }]
                    }
                  },
                  {
                    itemId: 'turn-row:turn_B',
                    sequence: 3,
                    body: {
                      kind: 'status',
                      turnLifecycle: { turnId: 'turn_B', startedAt: 20_000, outcome: 'success' }
                    }
                  },
                  {
                    itemId: 'msg:turn_B',
                    sequence: 4,
                    turnScope: { kind: 'turn', turnItemId: 'turn-row:turn_B' },
                    body: {
                      kind: 'message',
                      role: 'assistant',
                      blocks: [{ type: 'text', text: 'Only turn B reply' }]
                    }
                  },
                  {
                    itemId: 'msg:turn_C',
                    sequence: 5,
                    turnScope: { kind: 'turn', turnItemId: 'turn-row:turn_C' },
                    body: {
                      kind: 'message',
                      role: 'assistant',
                      blocks: [{ type: 'text', text: 'Later turn C reply' }]
                    }
                  }
                ]
              }
            }
          }
        })
      } as never
    )

    const link: ExternalConversationLink = {
      source: 'lark',
      externalId: `${FEISHU_APP_ID}:omt_bound_1`,
      sessionId: SESSION_ID,
      agent: 'claude',
      paneKey: chatPaneKey(SESSION_ID),
      bot: { kind: 'bot', botId: 'bot_bound' },
      createdAt: 1000
    }
    const saved = await enqueueCapturedSessionTurnReply(link, {
      sessionId: SESSION_ID,
      turnId: 'turn_B',
      completedAt: 25_000
    })
    expect(saved).toBe(true)
    expect(capturedAnchors).toMatchObject({ turnIds: ['turn_B'], withoutTurnAhead: true })
    expect(enqueuedRows).toHaveLength(1)
    expect(enqueuedRows[0]!.prose).toBe('Only turn B reply')

    // If the link is removed before journal reads finish, nothing may be written to the outbox.
    const skipped = await enqueueCapturedSessionTurnReply(
      link,
      { sessionId: SESSION_ID, turnId: 'turn_B', completedAt: 25_000 },
      () => false
    )
    expect(skipped).toBe(true)
    expect(enqueuedRows).toHaveLength(1)
  })

  it('reports Lark mirror content refusal notices as delivery failures instead of posted', async () => {
    const stateStore = new LarkStateStore(':memory:')
    stateStore.upsertThread({
      appId: FEISHU_APP_ID,
      threadId: 'omt_refuse_1',
      rootMessageId: 'om_root_refuse_1',
      chatId: 'oc_dm_1',
      botId: 'bot_refuse',
      direct: true
    })
    let replyCalls = 0
    const mirror = createLarkConversationMirror({
      stateStore,
      wsManager: { getConnectionState: () => 'connected' },
      bridge: { replyInThreadDisabled: new Set() },
      getRestClient: () =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal fake LarkRestClient simulating content refusal then refusal notice.
        ({
          domain: 'https://open.feishu.cn',
          replyMessage: async () => {
            replyCalls += 1
            if (replyCalls === 1) {
              throw new LarkApiError({
                httpStatus: 400,
                code: 230028,
                apiMessage: 'content refused',
                path: '/open-apis/im/v1/messages/om_root_refuse_1/reply'
              })
            }
            return { messageId: 'om_notice_1' }
          }
        }) as never
    })
    const mirrorLink: ExternalConversationLink = {
      source: 'lark',
      externalId: `${FEISHU_APP_ID}:omt_refuse_1`,
      sessionId: SESSION_ID,
      agent: 'claude',
      paneKey: chatPaneKey(SESSION_ID),
      bot: { kind: 'bot', botId: 'bot_refuse' },
      opener: { role: 'owner', dm: true },
      mirror: true,
      mirrorChosen: true,
      createdAt: 1000
    }
    const outcome = await mirror.post(
      mirrorLink,
      'cm_refuse_1',
      {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'Sensitive content' }]
      },
      new AbortController().signal
    )
    expect(outcome).toEqual({ ok: false, error: 'content_refused' })
  })

  it('subscribes with includeHeld, watches before summary reads, and isolates worker adoption failures', async () => {
    let subOptions: Record<string, unknown> | null = null
    setStructuredAgentSessionHost(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal fake host verifying subscribeTurnCompletions options.
      {
        subscribeTurnCompletions: (opts: Record<string, unknown>) => {
          subOptions = opts
          return () => {}
        }
      } as never
    )
    const stop = watchSessionTurnCompletion([SESSION_ID], () => {})
    expect(subOptions).toMatchObject({ includeHeld: true })
    stop()

    const bot: Bot = makeTestBot({
      id: 'bot_adopt_fail',
      name: 'Atlas',
      folderWorkspaceId: 'folder_adopt_fail',
      larkApps: [{ appId: FEISHU_APP_ID, region: 'feishu', botName: 'Atlas' }]
    })
    const store = makeMemoryStore(bot.folderWorkspaceId)
    const abort = new AbortController()
    const seam = { signal: abort.signal, attachExistingLink: vi.fn() }
    let emitCompletion:
      | ((c: { sessionId: string; turnId: string; completedAt: number }) => void)
      | null = null
    const capturedTurns: string[] = []
    let dbCalls = 0
    const fakeDb = {
      db: {
        prepare: () => ({
          run: () => {
            dbCalls += 1
            if (dbCalls === 1) {
              throw new Error('sqlite_locked')
            }
            return { changes: 1 }
          }
        })
      }
    }
    const fakeLarkHost = {
      ownerPlace: async () => ({
        externalId: `${FEISHU_APP_ID}:open_id:${OWNER_OPEN_ID}`,
        lastUsedAt: 100
      }),
      getRestClient: () => ({
        sendMessage: async () => ({ messageId: 'om_early_1', chatId: 'oc_dm_1' }),
        replyMessage: async () => ({ messageId: 'om_early_open_1', threadId: 'omt_early_1' }),
        deleteMessage: vi.fn(async () => {})
      }),
      wsManager: { getConnectionState: () => 'connected' as const },
      stateStore: new LarkStateStore(':memory:'),
      bridge: { startWatching: vi.fn() },
      repliesFilled: vi.fn()
    }
    const runtime = {
      store,
      getSeam: () => seam,
      larkHost: fakeLarkHost,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal failing-then-succeeding DB stub for worker adoption retry test.
      getOrchestrationDb: () => fakeDb as never,
      readJournal: async () => {
        // Turn completes during summary read before openAnchorThread starts.
        emitCompletion?.({ sessionId: SESSION_ID, turnId: 'turn_during_summary', completedAt: 10 })
        return null
      },
      watchTurnCompletion: (
        _ids: readonly string[],
        onCompleted: (c: { sessionId: string; turnId: string; completedAt: number }) => void
      ) => {
        emitCompletion = onCompleted
        return () => {
          emitCompletion = null
        }
      },
      enqueueCapturedTurnReply: async (
        _link: ExternalConversationLink,
        completion: { turnId: string }
      ) => {
        capturedTurns.push(completion.turnId)
        return true
      }
    }

    const first = await continueNativeChatInConnector(runtime, {
      bot,
      sessionId: SESSION_ID,
      agent: 'claude',
      channel: 'lark'
    })
    expect(first.status).toBe('continued')
    expect(seam.attachExistingLink).toHaveBeenCalledTimes(1)
    expect(capturedTurns).toEqual(['turn_during_summary'])
    expect(dbCalls).toBe(1)

    // Subsequent already_linked call retries the previously failed worker adoption cleanly.
    const second = await continueNativeChatInConnector(runtime, {
      bot,
      sessionId: SESSION_ID,
      agent: 'claude',
      channel: 'lark'
    })
    expect(second.status).toBe('already_linked')
    expect(dbCalls).toBe(3)
    abort.abort()
  })

  it('holds early inbound replies on a newly opened continuation topic until workspace link commit', async () => {
    let release!: () => void
    const done = new Promise<void>((resolve) => {
      release = resolve
    })
    holdPendingLarkContinuation(FEISHU_APP_ID, ['om_root_early', 'omt_early_1'], done)

    let resumed = false
    const inbound = waitPendingLarkContinuation(FEISHU_APP_ID, [
      'omt_early_1',
      'om_root_early'
    ]).then(() => {
      resumed = true
    })
    await Promise.resolve()
    expect(resumed).toBe(false)

    release()
    await inbound
    expect(resumed).toBe(true)

    let immediate = false
    await waitPendingLarkContinuation(FEISHU_APP_ID, ['omt_early_1']).then(() => {
      immediate = true
    })
    expect(immediate).toBe(true)

    // A root-only DM reply (no threadId / stale existingThreadId) refreshes DM thread lookup after wait.
    const stateStore = new LarkStateStore(':memory:')
    let releaseContainer!: () => void
    const commitGate = new Promise<void>((resolve) => {
      releaseContainer = resolve
    })
    holdPendingLarkContinuation(FEISHU_APP_ID, ['om_root_only'], commitGate)
    const openedPromise = openOrReuseLarkContainer({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: DM path never calls client methods.
      client: {} as never,
      stateStore,
      replyInThreadDisabled: new Set(),
      now: 2000,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal routed DM reply carrying rootId without threadId.
      routed: {
        app: { appId: FEISHU_APP_ID },
        bot: { id: 'bot_capture' },
        isGroup: false,
        event: {
          appId: FEISHU_APP_ID,
          messageId: 'om_phone_reply_1',
          chatId: 'oc_owner_dm',
          rootId: 'om_root_only'
        }
      } as never
    })
    await Promise.resolve()
    stateStore.upsertThread({
      appId: FEISHU_APP_ID,
      threadId: 'omt_committed_1',
      rootMessageId: 'om_root_only',
      chatId: 'oc_owner_dm',
      botId: 'bot_capture',
      direct: true
    })
    releaseContainer()
    const opened = await openedPromise
    expect(opened.containerId).toBe('omt_committed_1')
    expect(opened.replyToMessageId).toBe('om_root_only')
  })
})
