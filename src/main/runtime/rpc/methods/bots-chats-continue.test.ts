// Security & caller-gate regression tests for `bots.chats.continueInConnector` RPC.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { BotChatContinueInConnector } from '../../../../shared/rpc-contract/bots-params'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { makeTestBot } from '../../../../shared/bots/core/bot.test-fixture'
import {
  registerContinueInConnectorAdapter,
  type ContinueInConnectorAnchor
} from '../../../local-connectors/continue-in-connector'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { needsOrchestrationCallerResolution } from '../orchestration/callers/orchestration-session-caller'
import { DESKTOP_RPC_CALLER, LOCAL_CLI_RPC_CALLER } from '../callers/rpc-caller-identity'
import type { RpcContext } from '../core'
import { BOT_CHATS_CONTINUE_METHOD } from './bots-chats-continue'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: valid UUID v4 literals for test OrcaSessionIds.
const BOT_A_SESSION = '11111111-1111-4111-8111-111111111111' as OrcaSessionId
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: valid UUID v4 literals for test OrcaSessionIds.
const BOT_B_SESSION = '22222222-2222-4222-8222-222222222222' as OrcaSessionId
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: valid UUID v4 literals for test OrcaSessionIds.
const WORKER_SESSION = '33333333-3333-4333-8333-333333333333' as OrcaSessionId

describe('bots.chats.continueInConnector RPC security boundaries', () => {
  let db: OrchestrationDb
  let unregisterAdapter: (() => void) | undefined
  let openAnchorSpy: ReturnType<typeof vi.fn<() => Promise<ContinueInConnectorAnchor>>>

  const botA = makeTestBot({
    id: 'bot_a',
    name: 'AlphaBot',
    folderWorkspaceId: 'folder_bot_a'
  })
  const botB = makeTestBot({
    id: 'bot_b',
    name: 'BetaBot',
    folderWorkspaceId: 'folder_bot_b'
  })

  function installRecordStore() {
    const records = new Map<
      string,
      {
        sessionId: OrcaSessionId
        provider: string
        conversationName: string
        location: { executionHostId: string; workspaceId: string }
        status: string
        updatedAt: number
        providerHandleChain: never[]
        lastTurn: { state: string; at: number; prompt: string; reply: string }
      }
    >([
      [
        BOT_A_SESSION,
        {
          sessionId: BOT_A_SESSION,
          provider: 'claude',
          conversationName: 'Alpha chat',
          location: {
            executionHostId: LOCAL_EXECUTION_HOST_ID,
            workspaceId: folderWorkspaceKey(botA.folderWorkspaceId)
          },
          status: 'idle',
          updatedAt: 1000,
          providerHandleChain: [],
          lastTurn: { state: 'settled', at: 1000, prompt: 'hi', reply: 'hello from Alpha' }
        }
      ],
      [
        BOT_B_SESSION,
        {
          sessionId: BOT_B_SESSION,
          provider: 'claude',
          conversationName: 'Beta chat',
          location: {
            executionHostId: LOCAL_EXECUTION_HOST_ID,
            workspaceId: folderWorkspaceKey(botB.folderWorkspaceId)
          },
          status: 'idle',
          updatedAt: 1000,
          providerHandleChain: [],
          lastTurn: { state: 'settled', at: 1000, prompt: 'hi', reply: 'hello from Beta' }
        }
      ],
      [
        WORKER_SESSION,
        {
          sessionId: WORKER_SESSION,
          provider: 'claude',
          conversationName: 'Worker chat',
          location: {
            executionHostId: LOCAL_EXECUTION_HOST_ID,
            workspaceId: folderWorkspaceKey(botA.folderWorkspaceId)
          },
          status: 'idle',
          updatedAt: 1000,
          providerHandleChain: [],
          lastTurn: { state: 'settled', at: 1000, prompt: 'task', reply: 'working' }
        }
      ]
    ])
    setStructuredAgentSessionHost(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test StructuredAgentSessionHost stub for RPC security tests.
      {
        deps: {
          store: {
            getRecord: (id: string) => records.get(id) ?? null,
            getConversation: (id: string) => records.get(id) ?? null,
            listRecords: () => [...records.values()],
            listConversations: () => [...records.values()],
            listRecordsInWorkspace: (ws: string) =>
              [...records.values()].filter((r) => r.location.workspaceId === ws)
          }
        },
        journalReads: async () => null
      } as never
    )
  }

  function makeContext(overrides: Partial<RpcContext> = {}): RpcContext {
    const folders = [
      { id: botA.folderWorkspaceId, name: 'a', path: '/tmp/a', externalConversations: [] },
      { id: botB.folderWorkspaceId, name: 'b', path: '/tmp/b', externalConversations: [] }
    ]
    const store = {
      getRepos: () => [],
      getAllWorktreeMeta: () => ({}),
      getWorktreeMeta: () => undefined,
      getFolderWorkspace: (id: string) => folders.find((f) => f.id === id),
      getFolderWorkspaces: () => folders,
      getWorktrees: () => [],
      updateFolderWorkspace: (id: string, patch: { externalConversations?: unknown[] }) => {
        const hit = folders.find((f) => f.id === id)
        if (hit && patch.externalConversations) {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test folder record holds ExternalConversationLink entries.
          hit.externalConversations = [...patch.externalConversations] as never
        }
      },
      updateWorktree: () => {},
      setWorktreeMeta: () => {}
    }
    const seam = { signal: new AbortController().signal, attachExistingLink: vi.fn() }
    return {
      caller: DESKTOP_RPC_CALLER,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal runtime stub covering only fields read by bots.chats.continueInConnector.
      runtime: {
        bots: { assertEnabled: () => {}, enabled: () => true, list: () => [botA, botB] },
        ensureStructuredAgentSessionHost: async () => {},
        getOrchestrationDb: () => db,
        getExistingOrchestrationDb: () => db,
        listAutomationRuns: () => [],
        showAutomation: () => null,
        lookAround: { botOfLook: () => null, botOfTidyUp: () => null, isRunSession: () => false },
        requireStore: () => store,
        getExternalConversationSeam: () => seam,
        larkHost: null,
        larkHostLifecycle: null,
        notifyBotsChanged: vi.fn()
      } as never,
      ...overrides
    }
  }

  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
    db.botConversationActsFor.recordBotConversationActsFor(BOT_A_SESSION, {
      actsFor: [{ kind: 'owner' }]
    })
    installRecordStore()
    openAnchorSpy = vi.fn(async (): Promise<ContinueInConnectorAnchor> => ({
      source: 'lark',
      externalId: 'cli_0123456789abcdef:omt_1',
      chatId: 'oc_owner_dm',
      rootMessageId: 'om_root_1',
      threadId: 'omt_1',
      appId: 'cli_0123456789abcdef',
      account: 'lark:cli_0123456789abcdef',
      title: 'Alpha chat'
    }))
    unregisterAdapter = registerContinueInConnectorAdapter({
      channel: 'lark',
      label: 'Feishu / Lark',
      checkAvailable: async () => ({ available: true, lastActivityAt: 10 }),
      openAnchorThread: openAnchorSpy
    })
  })

  afterEach(() => {
    unregisterAdapter?.()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reset global host slot between tests.
    setStructuredAgentSessionHost(null as never)
    db.close()
  })

  it('allows same-bot local-cli caller to omit --chat and forwards explicit appId', async () => {
    expect(BotChatContinueInConnector.safeParse({ appId: 'not-valid' }).success).toBe(false)
    expect(BotChatContinueInConnector.safeParse({ appId: 'cli_0123456789abcdef' }).success).toBe(
      true
    )
    // RPC dispatch must resolve the verified session caller for in-chat CLI invocations.
    expect(
      needsOrchestrationCallerResolution(
        {
          id: 'req-continue-cli',
          authToken: 'test-token',
          method: 'bots.chats.continueInConnector',
          orchestrationCompatibilityEvidence: { agentSessionId: BOT_A_SESSION }
        },
        undefined
      )
    ).toBe(true)

    const result = await BOT_CHATS_CONTINUE_METHOD.handler(
      { callerSessionId: BOT_A_SESSION, appId: 'cli_0123456789abcdef' },
      makeContext({
        caller: LOCAL_CLI_RPC_CALLER,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal session orchestrationCaller stub for same-bot CLI test.
        orchestrationCaller: {
          kind: 'session',
          sessionId: BOT_A_SESSION,
          workspaceId: folderWorkspaceKey(botA.folderWorkspaceId)
        } as never
      })
    )
    expect(result).toMatchObject({
      status: 'continued',
      botId: botA.id,
      sessionId: BOT_A_SESSION,
      channel: 'lark',
      appId: 'cli_0123456789abcdef'
    })
    expect(openAnchorSpy).toHaveBeenCalledWith(
      expect.objectContaining({ appId: 'cli_0123456789abcdef' })
    )
  })

  it('rejects worker sub-sessions without calling adapter', async () => {
    const run = db.runs.createRun({
      objective: 'test run',
      coordinatorHandle: null,
      coordinatorPaneKey: `chat:${BOT_A_SESSION}`,
      coordinatorOrcaSessionId: BOT_A_SESSION
    })
    const task = db.tasks.createTask({ runId: run.id, spec: 'worker task' })
    db.dispatches.createDispatchContext({
      taskId: task.id,
      assigneeHandle: `orca_session_id:${WORKER_SESSION}`,
      assigneePaneKey: `chat:${WORKER_SESSION}`,
      creator: { kind: 'session', orcaSessionId: BOT_A_SESSION },
      maxDepth: 2
    })

    await expect(
      BOT_CHATS_CONTINUE_METHOD.handler(
        { botId: botA.id, chatId: WORKER_SESSION },
        makeContext({ caller: DESKTOP_RPC_CALLER })
      )
    ).rejects.toThrow(/Worker sub-sessions cannot be continued/)
    expect(openAnchorSpy).not.toHaveBeenCalled()
  })

  it('rejects cross-bot escalation, paired devices, and plugins without calling adapter', async () => {
    await expect(
      BOT_CHATS_CONTINUE_METHOD.handler(
        { bot: botB.name, chatId: BOT_B_SESSION, callerSessionId: BOT_A_SESSION },
        makeContext({
          caller: LOCAL_CLI_RPC_CALLER,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal session orchestrationCaller stub for cross-bot test.
          orchestrationCaller: {
            kind: 'session',
            sessionId: BOT_A_SESSION,
            workspaceId: folderWorkspaceKey(botA.folderWorkspaceId)
          } as never
        })
      )
    ).rejects.toThrow(/cross-bot/i)

    // Unverified local-cli caller declaring another bot's session must be rejected before adapter call.
    await expect(
      BOT_CHATS_CONTINUE_METHOD.handler(
        { bot: botB.name, chatId: BOT_B_SESSION, callerSessionId: BOT_B_SESSION },
        makeContext({ caller: LOCAL_CLI_RPC_CALLER })
      )
    ).rejects.toThrow(/Unverified callerSessionId/i)

    // Verified local-cli caller declaring a mismatched callerSessionId must be rejected.
    await expect(
      BOT_CHATS_CONTINUE_METHOD.handler(
        { bot: botA.name, chatId: BOT_A_SESSION, callerSessionId: BOT_B_SESSION },
        makeContext({
          caller: LOCAL_CLI_RPC_CALLER,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal session orchestrationCaller stub for mismatched caller test.
          orchestrationCaller: {
            kind: 'session',
            sessionId: BOT_A_SESSION,
            workspaceId: folderWorkspaceKey(botA.folderWorkspaceId)
          } as never
        })
      )
    ).rejects.toThrow(/does not match/i)

    // Verified session caller cannot target a different chat in the same bot home via --chat.
    await expect(
      BOT_CHATS_CONTINUE_METHOD.handler(
        { bot: botA.name, chatId: WORKER_SESSION, callerSessionId: BOT_A_SESSION },
        makeContext({
          caller: LOCAL_CLI_RPC_CALLER,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal session orchestrationCaller stub for same-home different-chat test.
          orchestrationCaller: {
            kind: 'session',
            sessionId: BOT_A_SESSION,
            workspaceId: folderWorkspaceKey(botA.folderWorkspaceId)
          } as never
        })
      )
    ).rejects.toThrow(/only continue its own chat/i)

    await expect(
      BOT_CHATS_CONTINUE_METHOD.handler(
        { botId: botA.id, chatId: BOT_A_SESSION },
        makeContext({
          pairedDeviceId: 'phone-1',
          caller: { kind: 'paired-device', deviceId: 'phone-1' }
        })
      )
    ).rejects.toThrow(/local host owner/i)

    await expect(
      BOT_CHATS_CONTINUE_METHOD.handler(
        { botId: botA.id, chatId: BOT_A_SESSION },
        makeContext({
          caller: DESKTOP_RPC_CALLER,
          plugin: { key: 'plug', name: 'Plug' }
        })
      )
    ).rejects.toThrow(/Plugins cannot continue/i)

    // Missing chat provenance must fail closed so legacy unproven/teammate chats cannot be continued.
    await expect(
      BOT_CHATS_CONTINUE_METHOD.handler(
        { botId: botB.id, chatId: BOT_B_SESSION },
        makeContext({ caller: DESKTOP_RPC_CALLER })
      )
    ).rejects.toThrow(/owner/i)

    expect(openAnchorSpy).not.toHaveBeenCalled()
  })
})
