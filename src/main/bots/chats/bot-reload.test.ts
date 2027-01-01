// Guards bots.reload authorization boundaries, idle reload preserving history, and busy-turn deferral.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import type { Bot } from '#shared/bot-types'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { createPendingSessionReloads } from '../../native-chat/agent-session-wire/delivery/structured-agent-session-pending-reload'
import { createStructuredAgentSessionOutgrownRetirement } from '../../native-chat/agent-session-wire/delivery/structured-agent-session-outgrown-retirement'
import type {
  StructuredAgentSessionHostSession,
  StructuredAgentSessionProviderChild
} from '../../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_THREAD as THREAD
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import {
  DESKTOP_RPC_CALLER,
  LOCAL_CLI_RPC_CALLER
} from '../../runtime/rpc/callers/rpc-caller-identity'
import type { RpcContext } from '../../runtime/rpc/core'
import { BOT_RELOAD_METHOD } from '../../runtime/rpc/methods/bots/chats/bots-reload'
import {
  asRuntime,
  asStub,
  attachChat,
  botLoc,
  HOME,
  makeBot,
  testChatId
} from './bot-finished-chat-close.test-fixture'

const MANAGER_HOME = testChatId(60)
const OTHER_HOME = testChatId(61)
const AT_REST_HOME = testChatId(62)
const SIDE_CHAT = testChatId(63)

describe('bots.reload RPC', () => {
  let rig: QueuedMessageTestRig | undefined
  let db: OrchestrationDb | undefined
  let tmpDir: string | undefined

  afterEach(async () => {
    setStructuredAgentSessionHost(null)
    await rig?.dispose()
    db?.close()
    void (tmpDir && rmSync(tmpDir, { recursive: true, force: true }))
    rig = db = tmpDir = undefined
  })

  async function setup() {
    tmpDir = mkdtempSync(join(tmpdir(), 'orca-bot-reload-'))
    const d = (db = new OrchestrationDb(join(tmpDir, 'orchestration.db')))
    const r = (rig = await createQueuedMessageTestRig({
      sessionId: HOME,
      location: botLoc(),
      restartable: true
    }))
    setStructuredAgentSessionHost(r.host)
    await eventually(() =>
      expect(r.host.collaboratorsForTests().sessions.get(HOME)?.child?.phase).toBe('ready')
    )

    const targetBot: Bot = {
      ...makeBot(HOME),
      id: 'bot-target',
      name: 'Target Bot'
    }
    const managerBot: Bot = {
      ...makeBot(MANAGER_HOME),
      id: 'bot-manager',
      name: 'Manager Bot',
      folderWorkspaceId: 'fw-manager',
      acceptedOffers: [{ offerId: 'offer-target', botId: targetBot.id }]
    }
    const otherBot: Bot = {
      ...makeBot(OTHER_HOME),
      id: 'bot-other',
      name: 'Unrelated Bot',
      folderWorkspaceId: 'fw-other'
    }
    const atRestBot: Bot = {
      ...makeBot(AT_REST_HOME),
      id: 'bot-rest',
      name: 'Resting Bot',
      folderWorkspaceId: 'fw-rest'
    }
    const bots = [targetBot, managerBot, otherBot, atRestBot]

    for (const [id, ws] of [
      [MANAGER_HOME, folderWorkspaceKey('fw-manager')],
      [OTHER_HOME, folderWorkspaceKey('fw-other')]
    ] as const) {
      expect(await attachChat(r.host, id, `thread-${id}`, botLoc(ws))).toMatchObject({ ok: true })
    }

    const lookAroundIds = new Set<string>()
    const runtime = asRuntime({
      parts: {
        bots: {
          lookAround: {
            botOfLook: (id: string) => (lookAroundIds.has(id) ? targetBot.id : null),
            botOfTidyUp: () => null
          },
          getExternalConversationSeam: () => undefined,
          records: {
            list: () => bots,
            enabled: () => true,
            assertEnabled: () => {},
            shareRoles: { readable: () => true, teamOf: () => undefined }
          }
        },
        records: {
          getTerminalHandleForPaneKey: () => null,
          teammateOfTerminalHandle: (handle: string) =>
            handle === 'term-mate' ? { botId: targetBot.id, accountId: 'acct-mate' } : null
        },
        agents: {
          isTerminalRunningAgent: async (handle: string) => handle === 'term-agent'
        },
        orchestration: {
          getExistingOrchestrationDb: () => d,
          getOrchestrationDb: () => d
        },
        chatHost: { ensureStructuredAgentSessionHost: async () => {} },
        chats: {
          chatTabPeople: () => ['owner'],
          chatTabPersonOf: () => 'owner' as const
        },
        commands: { automations: { list: () => [], listRuns: () => [] } }
      }
    })

    let seq = 0
    const seedTurn = async (
      sessionId: string,
      typedBy: { by: 'host' } | undefined,
      from?: { kind: 'agent'; senders: []; orchestration: null }
    ) => {
      seq += 1
      const journal = r.journal(sessionId)
      const fence = r.host.collaboratorsForTests().sessions.get(sessionId)?.child?.fence ?? 1
      const turnId = `t-${seq}`
      const userId = {
        provider: 'codex' as const,
        threadId: `thread-${sessionId}`,
        turnId,
        ordinal: 0
      }
      const user = await journal.appendItem(
        userId,
        {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: 'Reload target bot' }],
          ...(typedBy ? { typedBy } : {}),
          ...(from ? { from } : {})
        },
        { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
      await journal.appendItem(
        { provider: 'codex', threadId: `thread-${sessionId}`, turnId, ordinal: 1 },
        {
          kind: 'turn',
          turnId,
          state: 'running',
          userItemId: user.itemId
        },
        { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    }

    const callReload = (
      params: { bot?: string; botId?: string; chatId?: string; callerSessionId?: string },
      ctx: Partial<RpcContext> = { caller: DESKTOP_RPC_CALLER }
    ) =>
      BOT_RELOAD_METHOD.handler(
        params,
        asStub<RpcContext>({
          runtime,
          ...ctx
        })
      )

    return { r, targetBot, managerBot, otherBot, atRestBot, lookAroundIds, seedTurn, callReload }
  }

  it('reloads an idle bot child for the owner while preserving chat id and history, and spawns a fresh child on next turn', async () => {
    const { r, targetBot, callReload } = await setup()
    const firstChild = r.host.collaboratorsForTests().sessions.get(HOME)?.child
    expect(firstChild).toBeTruthy()

    // Seed a message in history so we verify reload keeps conversation history intact.
    await r.journal(HOME).appendItem(
      { provider: 'codex', threadId: THREAD, turnId: 'hist-1', ordinal: 0 },
      {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'prior history survives reload' }]
      },
      { fence: firstChild!.fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )

    const result = await callReload({ bot: targetBot.name }, { caller: DESKTOP_RPC_CALLER })
    expect(result).toEqual({
      botId: targetBot.id,
      bot: targetBot.name,
      status: 'reloaded',
      chats: [{ chatId: HOME, home: true, status: 'reloaded' }]
    })
    expect(r.host.collaboratorsForTests().sessions.get(HOME)?.child).toBeNull()

    // History and chat identity remain intact.
    const history = await r.host.history({ sessionId: HOME, direction: 'tail' })
    expect(history.ok).toBe(true)
    if (history.ok) {
      expect(
        history.page.items.some(
          (item) =>
            item.body.kind === 'message' &&
            item.body.blocks.some(
              (b) => b.type === 'text' && b.text === 'prior history survives reload'
            )
        )
      ).toBe(true)
    }

    // Next turn launches a fresh child on the exact same Home Chat.
    const next = r.send('after reload', undefined, { sessionId: HOME })
    await next.result
    await eventually(() => {
      const current = r.host.collaboratorsForTests().sessions.get(HOME)?.child
      if (current?.phase === 'starting') {
        r.proveOpen()
      }
      expect(current).not.toBeNull()
      expect(current).not.toBe(firstChild)
      expect(current?.phase).toBe('ready')
    })
  })

  it('defers reload while a turn is active and retires cleanly once idle without interrupting the turn', async () => {
    const { r, targetBot, callReload } = await setup()
    const activeChild = r.host.collaboratorsForTests().sessions.get(HOME)?.child
    const msgId = await r.workingSend({ sessionId: HOME })
    await r
      .journal(HOME)
      .appendItem(
        { provider: 'codex', threadId: THREAD, turnId: 'busy-turn', ordinal: 0 },
        { kind: 'turn', turnId: 'busy-turn', state: 'running' },
        { fence: activeChild!.fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )

    const result = await callReload({ botId: targetBot.id }, { caller: DESKTOP_RPC_CALLER })
    expect(result).toEqual({
      botId: targetBot.id,
      bot: targetBot.name,
      status: 'deferred',
      chats: [{ chatId: HOME, home: true, status: 'deferred' }]
    })
    // Active turn is NOT interrupted.
    expect(r.host.collaboratorsForTests().sessions.get(HOME)?.child).toBe(activeChild)
    expect(activeChild?.close).toBeUndefined()

    // Once the active turn finishes, the deferred reload retires the idle child automatically.
    await r.settleAccepted(msgId, 'busy-turn')
    await r.journal(HOME).appendItem(
      { provider: 'codex', threadId: THREAD, turnId: 'busy-turn', ordinal: 0 },
      {
        kind: 'turn',
        turnId: 'busy-turn',
        state: 'completed',
        outcome: 'success',
        completedAt: NOW + 1
      },
      { fence: activeChild!.fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    await eventually(() => {
      expect(r.host.collaboratorsForTests().sessions.get(HOME)?.child).toBeNull()
    })
  })

  it('reports notRunning when a bot has no running child', async () => {
    const { atRestBot, callReload } = await setup()
    const result = await callReload({ bot: atRestBot.name }, { caller: DESKTOP_RPC_CALLER })
    expect(result).toEqual({
      botId: atRestBot.id,
      bot: atRestBot.name,
      status: 'notRunning',
      chats: [{ chatId: AT_REST_HOME, home: true, status: 'notRunning' }]
    })
  })

  it('allows an authorized bot-manager proposer during an owner-typed turn and rejects unauthorized callers before side effects', async () => {
    const { r, targetBot, lookAroundIds, seedTurn, callReload } = await setup()
    const warmChild = r.host.collaboratorsForTests().sessions.get(HOME)?.child

    // 1. Unrelated bot (even in an owner-typed turn) is rejected without retiring targetBot.
    await seedTurn(OTHER_HOME, { by: 'host' })
    await expect(
      callReload(
        { bot: targetBot.name, callerSessionId: OTHER_HOME },
        {
          caller: LOCAL_CLI_RPC_CALLER,
          orchestrationCompatibilityEvidence: { agentSessionId: OTHER_HOME }
        }
      )
    ).rejects.toThrow(/reload/i)
    expect(r.host.collaboratorsForTests().sessions.get(HOME)?.child).toBe(warmChild)

    // 2. Non-owner teammate is rejected without retiring targetBot.
    await expect(
      callReload(
        { bot: targetBot.name },
        {
          caller: DESKTOP_RPC_CALLER,
          callerScope: {
            kind: 'bot-share',
            botId: targetBot.id,
            accountId: 'acct-mate',
            member: true
          }
        }
      )
    ).rejects.toThrow(/owner|reload/i)
    expect(r.host.collaboratorsForTests().sessions.get(HOME)?.child).toBe(warmChild)

    // 3. Look-around run is rejected without retiring targetBot.
    lookAroundIds.add(MANAGER_HOME)
    await expect(
      callReload(
        { bot: targetBot.name, callerSessionId: MANAGER_HOME },
        {
          caller: LOCAL_CLI_RPC_CALLER,
          orchestrationCompatibilityEvidence: { agentSessionId: MANAGER_HOME }
        }
      )
    ).rejects.toThrow(/Looking around/i)
    lookAroundIds.delete(MANAGER_HOME)
    expect(r.host.collaboratorsForTests().sessions.get(HOME)?.child).toBe(warmChild)

    // 4. Bot-manager proposer during a non-owner (agent mail) turn is rejected.
    await seedTurn(MANAGER_HOME, undefined, { kind: 'agent', senders: [], orchestration: null })
    await expect(
      callReload(
        { bot: targetBot.name, callerSessionId: MANAGER_HOME },
        {
          caller: LOCAL_CLI_RPC_CALLER,
          orchestrationCompatibilityEvidence: { agentSessionId: MANAGER_HOME }
        }
      )
    ).rejects.toThrow(/reload/i)
    expect(r.host.collaboratorsForTests().sessions.get(HOME)?.child).toBe(warmChild)

    // 5. Bot-manager proposer during an owner-typed turn IS authorized and reloads targetBot cleanly.
    await seedTurn(MANAGER_HOME, { by: 'host' })
    const result = await callReload(
      { bot: targetBot.name, callerSessionId: MANAGER_HOME },
      {
        caller: LOCAL_CLI_RPC_CALLER,
        orchestrationCompatibilityEvidence: { agentSessionId: MANAGER_HOME }
      }
    )
    expect(result.status).toBe('reloaded')
    expect(r.host.collaboratorsForTests().sessions.get(HOME)?.child).toBeNull()
  })

  it('reloads only the requested chat when a bot has two warm chats', async () => {
    const { r, targetBot, callReload } = await setup()
    expect(await attachChat(r.host, SIDE_CHAT, 'thread-side', botLoc())).toMatchObject({
      ok: true
    })
    await eventually(() =>
      expect(r.host.collaboratorsForTests().sessions.get(SIDE_CHAT)?.child?.phase).toBe('ready')
    )
    const homeChild = r.host.collaboratorsForTests().sessions.get(HOME)?.child
    const sideChild = r.host.collaboratorsForTests().sessions.get(SIDE_CHAT)?.child
    expect(homeChild).toBeTruthy()
    expect(sideChild).toBeTruthy()

    const result = await callReload(
      { bot: targetBot.name, chatId: `chat:${SIDE_CHAT}` },
      { caller: DESKTOP_RPC_CALLER }
    )
    expect(result).toEqual({
      botId: targetBot.id,
      bot: targetBot.name,
      status: 'reloaded',
      chats: [{ chatId: SIDE_CHAT, home: false, status: 'reloaded' }]
    })
    expect(r.host.collaboratorsForTests().sessions.get(SIDE_CHAT)?.child).toBeNull()
    expect(r.host.collaboratorsForTests().sessions.get(HOME)?.child).toBe(homeChild)
  })

  it('does not treat an unproven child.close as completed retirement and retries stop without onlyIf', async () => {
    const child = asStub<StructuredAgentSessionProviderChild>({
      generation: 'gen-1',
      fence: 1,
      phase: 'ready'
    })
    const cursor = { epoch: 'epoch-1', sequence: 0 }
    const session = asStub<StructuredAgentSessionHostSession>({
      child,
      journal: {
        cursor: () => cursor,
        physicalCursor: () => cursor,
        reads: {
          input: async () => ({ submission: null })
        }
      }
    })
    const sessions = new Map<string, StructuredAgentSessionHostSession>([[HOME, session]])
    let allowExit = false
    const stopCalls: { hasOnlyIf: boolean }[] = []
    const stopReloadAgent = vi.fn(async (_sessionId: string, onlyIf?: () => boolean) => {
      stopCalls.push({ hasOnlyIf: onlyIf !== undefined })
      if (onlyIf && child.close) {
        return
      }
      child.close ??= {
        cause: 'evict',
        evictedBy: 'bot-reload',
        resting: true,
        reason: null,
        recorded: Promise.resolve(null),
        requestedAt: cursor
      }
      if (!allowExit) {
        throw new Error('provider child exit was not proven')
      }
      session.child = null
    })

    const reloads = createPendingSessionReloads({
      sessions,
      serialize: (_id, task) => task(),
      delivering: () => false,
      startingFlight: () => false,
      readStopping: async () => false,
      retainedWork: () => ({
        currentWork: async () => ({
          kind: 'child-work' as const,
          working: false,
          activeTurn: false,
          actionablePrompt: false,
          newestTurnCompletedAt: undefined
        }),
        childWorkOpen: () => false,
        providerHoldsDispatch: () => false,
        childWork: () => []
      }),
      stopReloadAgent,
      isDisposed: () => false,
      logger: { warn: () => {}, error: () => {} }
    })

    // First reload fails exit proof with child.close set -> deferred, pending stays armed.
    expect(await reloads.reloadSession(HOME)).toBe('deferred')
    expect(session.child).toBe(child)
    expect(child.close).toBeDefined()
    expect(reloads.isPendingForChild(HOME, child)).toBe(true)

    // Second reload must NOT claim reloaded while child is still attached; it retries stop without onlyIf.
    expect(await reloads.reloadSession(HOME)).toBe('deferred')
    expect(session.child).toBe(child)
    expect(stopCalls[1]).toEqual({ hasOnlyIf: false })
    expect(reloads.isPendingForChild(HOME, child)).toBe(true)

    // Deferred retry also retries stop without onlyIf and keeps pending if still unproven.
    reloads.retryIfPending(HOME)
    await eventually(() => expect(stopCalls.length).toBe(3))
    expect(stopCalls[2]).toEqual({ hasOnlyIf: false })
    expect(reloads.isPendingForChild(HOME, child)).toBe(true)

    // Once process exit is proven and child detaches, retry clears pending and reports reloaded.
    allowExit = true
    expect(await reloads.reloadSession(HOME)).toBe('reloaded')
    expect(session.child).toBeNull()
    expect(reloads.isPendingForChild(HOME, child)).toBe(false)
  })

  it('preserves pending deferred reload requests when a retry read rejects, and clears on disposal', async () => {
    const child = asStub<StructuredAgentSessionProviderChild>({
      generation: 'gen-retry-err',
      fence: 1,
      phase: 'ready'
    })
    const cursor = { epoch: 'epoch-1', sequence: 0 }
    let failQueuedRead = false
    let failReadStopping = false
    let failCurrentWork = false
    let working = true
    let disposed = false
    const session = asStub<StructuredAgentSessionHostSession>({
      child,
      journal: {
        cursor: () => cursor,
        physicalCursor: () => cursor,
        reads: {
          input: async () => {
            if (failQueuedRead) {
              throw new Error('sql reader worker restarted')
            }
            return { submission: null }
          }
        }
      }
    })
    const sessions = new Map<string, StructuredAgentSessionHostSession>([[HOME, session]])
    const warnings: unknown[] = []
    const reloads = createPendingSessionReloads({
      sessions,
      serialize: (_id, task) => task(),
      delivering: () => false,
      startingFlight: () => false,
      readStopping: async () => {
        if (failReadStopping) {
          throw new Error('readStopping transient error')
        }
        return false
      },
      retainedWork: () => ({
        currentWork: async () => {
          if (failCurrentWork) {
            throw new Error('currentWork transient error')
          }
          return {
            kind: 'child-work' as const,
            working,
            activeTurn: working,
            actionablePrompt: false,
            newestTurnCompletedAt: undefined
          }
        },
        childWorkOpen: () => false,
        providerHoldsDispatch: () => false,
        childWork: () => []
      }),
      stopReloadAgent: async () => {
        session.child = null
      },
      isDisposed: () => disposed,
      logger: {
        warn: (_msg, fields) => warnings.push(fields.error),
        error: () => {}
      }
    })

    // Arm deferred reload while busy.
    expect(await reloads.reloadSession(HOME)).toBe('deferred')
    expect(reloads.hasPending(HOME)).toBe(true)

    // Child becomes idle, then each retry read path transiently rejects once.
    working = false
    for (const trigger of [
      () => (failReadStopping = true),
      () => (failQueuedRead = true),
      () => (failCurrentWork = true)
    ]) {
      const before = warnings.length
      trigger()
      reloads.retryIfPending(HOME)
      await eventually(() => expect(warnings.length).toBe(before + 1))
      failReadStopping = false
      failQueuedRead = false
      failCurrentWork = false
      expect(session.child).toBe(child)
      expect(reloads.hasPending(HOME)).toBe(true)
    }

    // Once reads recover, the next retry retires the idle child and clears pending.
    reloads.retryIfPending(HOME)
    await eventually(() => expect(session.child).toBeNull())
    expect(reloads.hasPending(HOME)).toBe(false)

    // Disposal still clears pending even if a read rejects during retry.
    const child2 = asStub<StructuredAgentSessionProviderChild>({
      generation: 'gen-retry-dispose',
      fence: 2,
      phase: 'ready'
    })
    session.child = child2
    let throwOnDispose = false
    const reloadsWithDispose = createPendingSessionReloads({
      sessions,
      serialize: (_id, task) => task(),
      delivering: () => false,
      startingFlight: () => false,
      readStopping: async () => false,
      retainedWork: () => ({
        currentWork: async () => {
          if (throwOnDispose) {
            disposed = true
            throw new Error('reader closed on dispose')
          }
          return {
            kind: 'child-work' as const,
            working: true,
            activeTurn: true,
            actionablePrompt: false,
            newestTurnCompletedAt: undefined
          }
        },
        childWorkOpen: () => false,
        providerHoldsDispatch: () => false,
        childWork: () => []
      }),
      stopReloadAgent: async () => {
        session.child = null
      },
      isDisposed: () => disposed,
      logger: {
        warn: (_msg, fields) => warnings.push(fields.error),
        error: () => {}
      }
    })
    const beforeDisposeWarn = warnings.length
    expect(await reloadsWithDispose.reloadSession(HOME)).toBe('deferred')
    expect(reloadsWithDispose.hasPending(HOME)).toBe(true)
    throwOnDispose = true
    reloadsWithDispose.retryIfPending(HOME)
    await eventually(() => expect(warnings.length).toBe(beforeDisposeWarn + 1))
    expect(reloadsWithDispose.hasPending(HOME)).toBe(false)
  })

  it('defers immediate reload and retries while keptLaunchOutgrown reports unacked replay, retiring once durable', async () => {
    const child = asStub<StructuredAgentSessionProviderChild>({
      generation: 'gen-kept-replay',
      fence: 1,
      phase: 'ready'
    })
    const cursor = { epoch: 'epoch-1', sequence: 0 }
    const session = asStub<StructuredAgentSessionHostSession>({
      child,
      journal: {
        cursor: () => cursor,
        physicalCursor: () => cursor,
        reads: { input: async () => ({ submission: null }) }
      }
    })
    const sessions = new Map<string, StructuredAgentSessionHostSession>([[HOME, session]])
    let keptVerdict: boolean | 'pending' | undefined = false
    const keptChecks: number[] = []
    const stopReloadAgent = vi.fn(async () => {
      session.child = null
    })
    const reloads = createPendingSessionReloads({
      sessions,
      serialize: (_id, task) => task(),
      delivering: () => false,
      startingFlight: () => false,
      readStopping: async () => false,
      retainedWork: () => ({
        currentWork: async () => ({
          kind: 'child-work' as const,
          working: false,
          activeTurn: false,
          actionablePrompt: false,
          newestTurnCompletedAt: undefined
        }),
        childWorkOpen: () => false,
        providerHoldsDispatch: () => false,
        childWork: () => []
      }),
      keptLaunchOutgrown: async () => {
        keptChecks.push(1)
        return keptVerdict
      },
      stopReloadAgent,
      isDisposed: () => false,
      logger: { warn: () => {}, error: () => {} }
    })

    // Immediate reload on idle child with keptLaunchOutgrown === false must defer and stay armed.
    expect(await reloads.reloadSession(HOME)).toBe('deferred')
    expect(stopReloadAgent).not.toHaveBeenCalled()
    expect(session.child).toBe(child)
    expect(reloads.hasPending(HOME)).toBe(true)

    // Retry while keptLaunchOutgrown === 'pending' must also keep child attached and stay armed.
    keptVerdict = 'pending'
    const checksBeforePending = keptChecks.length
    reloads.retryIfPending(HOME)
    await eventually(() => expect(keptChecks.length).toBeGreaterThan(checksBeforePending))
    expect(stopReloadAgent).not.toHaveBeenCalled()
    expect(session.child).toBe(child)
    expect(reloads.hasPending(HOME)).toBe(true)

    // Retry while keptLaunchOutgrown === false keeps child attached and stays armed.
    keptVerdict = false
    const checksBeforeFalse = keptChecks.length
    reloads.retryIfPending(HOME)
    await eventually(() => expect(keptChecks.length).toBeGreaterThan(checksBeforeFalse))
    expect(stopReloadAgent).not.toHaveBeenCalled()
    expect(session.child).toBe(child)
    expect(reloads.hasPending(HOME)).toBe(true)

    // Once replay becomes durable (true), retry retires the idle child and clears pending.
    keptVerdict = true
    reloads.retryIfPending(HOME)
    await eventually(() => expect(session.child).toBeNull())
    expect(stopReloadAgent).toHaveBeenCalledTimes(1)
    expect(reloads.hasPending(HOME)).toBe(false)
  })

  it('honors keptLaunchOutgrown on delivery and outgrown retirement triggered by a pending reload', async () => {
    let keptVerdict: boolean | 'pending' | undefined = false
    let keptCalls = 0
    const r = (rig = await createQueuedMessageTestRig({
      sessionId: HOME,
      location: botLoc(),
      restartable: true,
      wrapAdapter: (scripted) => ({
        ...scripted,
        acquire: async (request) => {
          const result = await scripted.acquire(request)
          // Fresh child after retirement is no longer a kept reattached child.
          if (keptVerdict === true) {
            keptVerdict = undefined
          }
          return result
        },
        keptLaunchOutgrown: async () => {
          keptCalls += 1
          return keptVerdict
        }
      })
    }))
    await eventually(() => {
      expect(r.host.collaboratorsForTests().sessions.get(HOME)?.child?.phase).toBe('ready')
      expect(r.host.startingSessionIds()).toEqual([])
    })
    const firstChild = r.host.collaboratorsForTests().sessions.get(HOME)?.child
    expect(firstChild).toBeTruthy()

    // Explicit host reload on idle kept child defers specifically because keptLaunchOutgrown returned false.
    const callsBeforeReload = keptCalls
    expect(await r.host.reloadSessionChild(HOME)).toBe('deferred')
    expect(keptCalls).toBeGreaterThan(callsBeforeReload)
    expect(r.host.collaboratorsForTests().sessions.get(HOME)?.child).toBe(firstChild)

    // Direct check on outgrown retirement with pending reload: false and 'pending' refuse retirement.
    const stopped: string[] = []
    const retire = createStructuredAgentSessionOutgrownRetirement({
      deps: r.host.deps,
      sessions: r.host.collaboratorsForTests().sessions,
      retainedWork: () => ({
        currentWork: async () => ({
          kind: 'child-work' as const,
          working: false,
          activeTurn: false,
          actionablePrompt: false,
          newestTurnCompletedAt: undefined
        }),
        childWorkOpen: () => false,
        providerHoldsDispatch: () => false,
        childWork: () => []
      }),
      readStopping: async () => false,
      reloadRequested: () => true,
      stopOutgrownAgent: async (sessionId) => {
        stopped.push(sessionId)
      }
    })
    keptVerdict = false
    expect(await retire(HOME, undefined, undefined)).toBe('current')
    expect(stopped).toEqual([])
    keptVerdict = 'pending'
    expect(await retire(HOME, undefined, undefined)).toBe('current')
    expect(stopped).toEqual([])

    // Delivery path with reloadPending armed and keptLaunchOutgrown === false does NOT retire firstChild.
    keptVerdict = false
    const send1 = r.send('deliver while kept reload waits on replay', undefined, {
      sessionId: HOME
    })
    await send1.result
    await eventually(() => {
      expect(r.dispatch.mock.calls.some(([c]) => c.clientMessageId === send1.id)).toBe(true)
    })
    expect(r.host.collaboratorsForTests().sessions.get(HOME)?.child).toBe(firstChild)
    await r.settleAccepted(send1.id, 'turn-reload-unacked')
    await eventually(async () => {
      const work = await r.host.currentWork(HOME)
      expect(work?.working()).toBe(false)
    })
    expect(r.host.collaboratorsForTests().sessions.get(HOME)?.child).toBe(firstChild)

    // Once replay is durable (true), the armed reload retires firstChild on the next idle delivery.
    keptVerdict = true
    const send2 = r.send('deliver after replay durable', undefined, { sessionId: HOME })
    await send2.result
    await eventually(() => {
      const current = r.host.collaboratorsForTests().sessions.get(HOME)?.child
      expect(current).not.toBeNull()
      expect(current).not.toBe(firstChild)
      expect(current?.phase).toBe('ready')
      expect(r.dispatch.mock.calls.some(([c]) => c.clientMessageId === send2.id)).toBe(true)
    })
  })
})
