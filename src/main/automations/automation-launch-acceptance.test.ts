// A run's launch counts as taken the moment its agent has the prompt: the chat's journal admitted it,
// or its terminal started. A send its limit outran is never admitted after the run already failed.
import { closeTestStores, testState } from '../persistence/persistence-test-harness'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AutomationService } from './automation-service'
import { createRunTerminalRetention } from './terminal-retention/run-terminal-retention'
import { botChatSessions, type BotChatHost } from '../bots/bot-chat-session'
import { launchAutomationChatAgent } from './launch/automation-chat-agent-launch'
import { createRuntimeAutomationService } from './runtime-automation-service'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { STRUCTURED_AGENT_SESSION_START_WAIT_MS } from '../native-chat/agent-session-wire/delivery/structured-agent-session-send-settlement'
import { TERMINAL_AGENT_START_LIMIT_MS } from './dispatch/automation-launch-steps'
import { resolveWorktreeAddTimeoutMs } from '../git/worktrees/worktree-operation-options'
import type { AutomationRun } from '../../shared/automations/history/automation-run'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { BotGroupRuntime } from '../bots/bot-group-runtime'
import type { BotGroupMessage } from '../../shared/bots/bot-group'
import {
  agentIdentityDispatcher,
  bot,
  failThenWake,
  hold,
  storeWith,
  TURN_ENDED
} from './automation-launch.test-fixture'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(`encrypted:${plaintext}`, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8').slice('encrypted:'.length)
  }
}))
// A group room run's one turn, the member session the automation names.
vi.mock('../bots/bot-group-turn-reservation', () => ({
  reserveGroupTurns: async (
    ...[, , , , botIds]: [unknown, unknown, unknown, unknown, string[]]
  ) => ({
    turns: [
      {
        sessionId: 'bot-group-member-1',
        botId: botIds[0],
        botName: 'Reviewer',
        operationId: 'group-turn-1'
      }
    ],
    contexts: []
  })
}))
// The terminal test runs the runtime wiring with its runtime-only parts stubbed.
vi.mock('./bot-automation-service-wiring', () => ({
  bindBotAutomations: () => {},
  botAutomationServiceOptions: () => ({})
}))
vi.mock('./terminal-retention/runtime-run-terminal-retention', () => ({
  createRuntimeRunTerminalRetention: () => ({ sweep: async () => {}, drain: async () => {} })
}))
vi.mock('./observation/runtime-terminal-run-observer', () => ({
  AGENT_HOOKS_REVIEW_BLOCKED_ERROR: 'hooks-review-blocked',
  createRuntimeAutomationRunTerminalObserver: () => ({
    resolveRunTerminal: () => null,
    observeCompletion: () => new Promise(() => {})
  })
}))

/** A reused chat whose host admits the prompt once `journal` frees, in the host's order: the queued
 *  mutation's check, the journal's own work, the check inside the admission write, its commit. */
function reusedChatHost(journal: Promise<unknown>, afterCommit: Promise<unknown>) {
  const committed: string[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: chat reuse calls only send and revealSession on the host
  const host = {
    send: async (
      _caller: unknown,
      params: { beforeRun?: () => void; admitting?: () => void; admitted?: () => void }
    ) => {
      params.beforeRun?.()
      await journal
      params.admitting?.()
      committed.push('prompt')
      params.admitted?.()
      await afterCommit
      return { ok: true }
    },
    revealSession: () => new Promise(() => {})
  } as unknown as Parameters<typeof setStructuredAgentSessionHost>[0]
  setStructuredAgentSessionHost(host)
  return committed
}

async function reusedChatService() {
  const { store, automation } = await storeWith({
    launchSetupPatch: { surface: 'chat' },
    reuseSession: true
  })
  const previous: AutomationRun = {
    ...store.createAutomationRun(automation, Date.parse('2026-11-30T09:00:00Z'), 'scheduled'),
    sessionKind: 'chat',
    chatSessionId: 'chat-1'
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: chat reuse reads only these before its send
  const runtime = {
    openAgentSessionRecordStore: async () => ({
      readOnly: false,
      selectWritableRecord: () => ({ kind: 'writable' }),
      isSessionUnreadable: () => false,
      getConversation: () => ({
        provider: 'claude',
        location: { workspaceId: 'r1::wt1' },
        currentFence: 1
      })
    }),
    ensureStructuredAgentSessionHost: async () => {}
  } as unknown as OrcaRuntimeService
  const service = new AutomationService(store, {
    terminalLauncher: {
      launch: async () => ({ workspaceId: 'r1::wt1', terminalSessionId: 'unused' }),
      available: () => true
    },
    chatDispatcher: (request) =>
      launchAutomationChatAgent(runtime, { ...request, runs: [previous] })
  })
  return { store, automation, service }
}

const LIMIT = STRUCTURED_AGENT_SESSION_START_WAIT_MS
const ROOM = 'bot-group-member-1'
type SendSettled = 'accepted' | 'rejected'

/** An idle chat's host: admits a send once `journal` frees, in the host's order, then settles it as
 *  `settled` says once its agent starts or fails to. */
function idleChatHost(journal: Promise<unknown>, settled: Promise<SendSettled>) {
  const committed: string[] = []
  const submission = (clientMessageId: string, dispatchState: SendSettled | 'pending') => ({
    clientMessageId,
    dispatchState,
    ...(dispatchState === 'rejected' ? { reason: 'The agent could not start.' } : {})
  })
  return {
    committed,
    deps: {
      store: {
        getConversation: () => ({ provider: bot.agent, sessionId: 'home-chat' }),
        requireWritableRecord: () => ({ lease: { runtimeFence: 1 } })
      }
    },
    journalReads: async () => ({ operationSent: async () => false }),
    send: async (
      _caller: unknown,
      params: {
        envelope: { clientOperationId: string }
        beforeRun?: () => void
        admitting?: () => void
        admitted?: () => void
      }
    ) => {
      params.beforeRun?.()
      await journal
      params.admitting?.()
      committed.push('prompt')
      params.admitted?.()
      const id = params.envelope.clientOperationId
      return { ok: true, value: { clientMessageId: id, submission: submission(id, 'pending') } }
    },
    waitForSendSettlement: async (_sessionId: string, id: string) => ({
      ok: true,
      value: { clientMessageId: id, submission: submission(id, await settled) }
    })
  }
}

function chatsOn(host: unknown) {
  return botChatSessions({
    bots: { list: () => [bot], setHome: async () => bot },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the Chat send reads only getConversation, requireWritableRecord, send and waitForSendSettlement
    host: async () => host as BotChatHost,
    createChat: async () => {},
    showTab: async () => {},
    closeChat: async () => ({ stopped: true }),
    dropUnreadMail: async () => {}
  })
}

function unusedChats() {
  return chatsOn(null)
}

async function identityChatRun(host: ReturnType<typeof idleChatHost>) {
  const { store, automation } = await storeWith({
    bot: { botId: bot.id, runsIn: 'chat', resultsTo: 'chat' }
  })
  const { dispatcher, results } = agentIdentityDispatcher(chatsOn(host))
  const service = new AutomationService(store, { botDispatcher: dispatcher })
  return { service, store, automation, results }
}

/** A room with the bot as its one member, whose run post is the only line. */
function groupRoom(): BotGroupRuntime {
  let posted: BotGroupMessage | null = null
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a group room run reads only these
  return {
    queues: new Map(),
    deliveries: new Set(),
    changed: () => {},
    runtime: {
      bots: { list: () => [bot], enabled: () => true },
      ensureStructuredAgentSessionHost: async () => {}
    },
    store: {
      memberOf: () => ({ member: { botId: bot.id }, group: { id: 'room-1' }, threadId: null }),
      room: () => ({ members: [{ sessionId: ROOM }] }),
      get: () => ({ name: 'Room' }),
      append: (message: BotGroupMessage) => (posted = { ...message, sequence: 1 }),
      setLatest: () => {},
      pendingContext: () => '',
      message: () => posted,
      update: () => {},
      delivered: () => {}
    }
  } as unknown as BotGroupRuntime
}

describe('successful automation tab retirement', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-automation-retirement-test-'))
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('retires only a successful opted-in run after recording its output', async () => {
    const { store, automation } = await storeWith({ closeTabOnSuccess: true, reuseSession: true })
    expect(automation.reuseSession).toBe(false)
    const successful = store.createAutomationRun(automation, 1000, 'manual')
    const failed = store.createAutomationRun(automation, 2000, 'manual')
    const ordinary = store.createAutomationRun(
      store.updateAutomation(automation.id, { closeTabOnSuccess: false }),
      3000,
      'manual'
    )
    const openTabs = new Set([successful.id, failed.id, ordinary.id])
    const service = new AutomationService(store, {
      closeSuccessfulRunTab: async (run) => {
        const saved = store.listAutomationRuns(automation.id).find((entry) => entry.id === run.id)
        if (saved?.outputSnapshot?.content === 'Daily report delivered') {
          openTabs.delete(run.id)
        }
      }
    })
    for (const run of [successful, failed, ordinary]) {
      await service.markDispatchResult({
        runId: run.id,
        status: 'dispatched',
        terminalPaneKey: `${run.id}:5604d8ff-83bb-4e51-93d9-4dbe54351825`,
        terminalPtyId: run.id
      })
      await service.markDispatchResult({
        runId: run.id,
        status: run.id === failed.id ? 'dispatch_failed' : 'completed',
        outputSnapshot: {
          format: 'plain_text',
          content: 'Daily report delivered',
          capturedAt: 4000,
          truncated: false
        }
      })
    }
    expect([...openTabs]).toEqual([failed.id, ordinary.id])
    const retention = createRunTerminalRetention({
      listRuns: () => store.listAutomationRuns(automation.id),
      terminalClientUse: () => 'unused',
      runTerminalAlive: (run) => openTabs.has(run.id),
      runPaneKept: () => false,
      shellAloneAtPrompt: async () => true,
      closeRunTerminal: async (run) => openTabs.delete(run.id),
      runOwnsWorkspace: () => false,
      sleepRunWorkspace: async () => false,
      forgetRunTerminal: async () => {},
      inAutomationLane: (id, operation) => service.runInAutomationLane(id, operation)
    })
    await retention.drain()
    expect([...openTabs]).toEqual([failed.id])
  })
})

describe('a launch counts as taken once its agent has the prompt', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-automations-acceptance-test-'))
    vi.useFakeTimers({
      toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'performance']
    })
    vi.setSystemTime(new Date('2026-11-30T09:31:00Z'))
  })

  afterEach(async () => {
    setStructuredAgentSessionHost(null)
    await closeTestStores()
    vi.useRealTimers()
    vi.restoreAllMocks()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it("counts a reused chat's run as taken when its journal admitted the prompt just before the limit", async () => {
    const journal = hold(undefined)
    const afterCommit = hold(undefined)
    const committed = reusedChatHost(journal.held, afterCommit.held)
    const { store, automation, service } = await reusedChatService()
    const run = await service.runNow(automation.id)
    const current = () => store.listAutomationRuns(automation.id).find((r) => r.id === run.id)
    await vi.waitFor(() => expect(current()?.status).toBe('dispatching'))

    await vi.advanceTimersByTimeAsync(STRUCTURED_AGENT_SESSION_START_WAIT_MS - 1_000)
    journal.release()
    await vi.advanceTimersByTimeAsync(2_000)

    expect(committed).toEqual(['prompt'])
    expect(current()).toMatchObject({ status: 'dispatched', chatSessionId: 'chat-1' })
    service.stop()
  })

  it("never admits a reused chat's prompt once its limit ran out while the journal was busy", async () => {
    const journal = hold(undefined)
    const committed = reusedChatHost(journal.held, Promise.resolve())
    const { store, automation, service } = await reusedChatService()

    const failed = await failThenWake(
      service,
      store,
      automation.id,
      STRUCTURED_AGENT_SESSION_START_WAIT_MS,
      journal.release
    )

    expect(failed).toMatchObject({ status: 'dispatch_failed', errorCode: 'chatDidNotTakeRun' })
    expect(committed).toEqual([])
    service.stop()
  })

  it("counts an agent's Chat run as taken once admitted, though its agent starts after the limit", async () => {
    const started = hold<SendSettled>('accepted')
    const { service, store, automation, results } = await identityChatRun(
      idleChatHost(Promise.resolve(), started.held)
    )

    const run = await failThenWake(service, store, automation.id, LIMIT, started.release)

    expect(run).toMatchObject({ status: 'completed', chatSessionId: 'home-chat' })
    expect(results.couldNotStart).not.toHaveBeenCalled()
    expect(results.deliver).toHaveBeenCalledTimes(1)
    service.stop()
  })

  it("never admits an agent's Chat prompt once its limit ran out while the journal was busy", async () => {
    const journal = hold(undefined)
    const host = idleChatHost(journal.held, Promise.resolve('accepted'))
    const { service, store, automation } = await identityChatRun(host)

    const failed = await failThenWake(service, store, automation.id, LIMIT, journal.release)

    expect(failed).toMatchObject({ status: 'dispatch_failed', errorCode: 'chatDidNotTakeRun' })
    expect(host.committed).toEqual([])
    service.stop()
  })

  it("ends an agent's Chat run once when its agent fails to start after the limit", async () => {
    const started = hold<SendSettled>('rejected')
    const { service, store, automation, results } = await identityChatRun(
      idleChatHost(Promise.resolve(), started.held)
    )
    const refused = {
      outcome: 'failure',
      message: '',
      error: 'The agent could not start.'
    } as const
    // The run's turn ends as its chat settles the send: refused once its agent fails to start.
    results.watch = async () => ({
      next: async () => ((await started.held) === 'rejected' ? refused : TURN_ENDED),
      dispose: () => {}
    })
    results.deliver.mockImplementation(async ({ ended }) =>
      'outcome' in ended && ended.outcome === 'failure'
        ? { status: 'dispatch_failed', error: ended.error ?? null }
        : { status: 'completed' }
    )

    const atLimit = await failThenWake(service, store, automation.id, LIMIT, started.release)

    // The run took the launch at its limit, so its turn watch alone reports the refusal.
    expect(atLimit?.status).toBe('dispatched')
    expect(results.deliver).toHaveBeenCalledTimes(1)
    expect(results.deliver.mock.calls[0]?.[0].ended).toEqual(refused)
    expect(results.couldNotStart).not.toHaveBeenCalled()
    const run = store.listAutomationRuns(automation.id).find((entry) => entry.id === atLimit?.id)
    expect(run).toMatchObject({ status: 'dispatch_failed', error: 'The agent could not start.' })
    service.stop()
  })

  it("ends an agent's Chat run once when its agent fails to start inside the limit", async () => {
    const { service, store, automation, results } = await identityChatRun(
      idleChatHost(Promise.resolve(), Promise.resolve('rejected'))
    )

    const started = await service.runNow(automation.id)
    await vi.advanceTimersByTimeAsync(5_000)

    const run = store.listAutomationRuns(automation.id).find((entry) => entry.id === started.id)
    expect(run?.status).toBe('dispatch_failed')
    expect(results.couldNotStart).toHaveBeenCalledTimes(1)
    expect(results.deliver).not.toHaveBeenCalled()
    service.stop()
  })

  it('counts a group room run as taken once admitted, though its agent starts after the limit', async () => {
    const started = hold<SendSettled>('accepted')
    const host = idleChatHost(Promise.resolve(), started.held)
    setStructuredAgentSessionHost(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a group turn reads only journalReads, deps.store, send and waitForSendSettlement
      host as unknown as Parameters<typeof setStructuredAgentSessionHost>[0]
    )
    const { store, automation } = await storeWith({
      bot: { botId: bot.id, runsIn: 'chat', chat: { sessionId: ROOM }, resultsTo: 'chat' }
    })
    const { dispatcher, results } = agentIdentityDispatcher(unusedChats(), groupRoom())
    const service = new AutomationService(store, { botDispatcher: dispatcher })

    const run = await failThenWake(service, store, automation.id, LIMIT, started.release)

    expect(run).toMatchObject({ status: 'completed' })
    expect(host.committed).toEqual(['prompt'])
    expect(results.deliver).toHaveBeenCalledTimes(1)
    service.stop()
  })

  it('reports a new workspace whose agent terminal started as started when its setup lookup outlives the limit', async () => {
    const { store, automation } = await storeWith({
      workspaceMode: 'new_per_run',
      workspaceId: null,
      setupDecision: 'run',
      setupTrustHash: 'approved'
    })
    let lookingUp = false
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a new-workspace launch and its setup lookup read only these
    const runtime = {
      createManagedWorktree: async (args: {
        onStartupPromptCarry?: (carried: boolean) => void
      }) => {
        // The launch line carried the run's prompt.
        args.onStartupPromptCarry?.(true)
        return {
          worktree: { id: 'r1::wt2', displayName: 'wt2' },
          startupTerminal: { handle: 'terminal-1', paneKey: 'tab-1:1' }
        }
      },
      // The setup lookup after the agent terminal started outlives the launch's limit.
      showManagedWorktree: () => {
        lookingUp = true
        return new Promise(() => {})
      },
      canOpenRunTerminals: () => true,
      openedAgentSessionRecordStore: () => null,
      setAutomationService: () => {},
      notifyAutomationsChanged: () => {}
    } as unknown as OrcaRuntimeService
    const service = createRuntimeAutomationService({
      store,
      runtime,
      allowRemoteHostScheduling: false
    })

    const started = await service.runNow(automation.id)
    // The launch modules load lazily, outside fake time: the limit runs out only once it is looking up.
    await vi.waitFor(() => expect(lookingUp).toBe(true))
    await vi.advanceTimersByTimeAsync(resolveWorktreeAddTimeoutMs() + TERMINAL_AGENT_START_LIMIT_MS)

    const run = store.listAutomationRuns(automation.id).find((entry) => entry.id === started.id)
    expect(run).toMatchObject({ status: 'dispatched', workspaceId: 'r1::wt2' })
    service.stop()
  })
})
