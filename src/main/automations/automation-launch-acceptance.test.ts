// A run's launch counts as taken the moment its agent has the prompt: the chat's journal admitted it,
// or its terminal started. A send its limit outran is never admitted after the run already failed.
import { closeTestStores, testState } from '../persistence/persistence-test-harness'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AutomationService } from './automation-service'
import { botChatSessions, type BotChatHost } from '../bots/bot-chat-session'
import { launchAutomationChatAgent } from './launch/automation-chat-agent-launch'
import { createRuntimeAutomationService } from './runtime-automation-service'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { STRUCTURED_AGENT_SESSION_START_WAIT_MS } from '../native-chat/agent-session-wire/delivery/structured-agent-session-send-settlement'
import { TERMINAL_AGENT_START_LIMIT_MS } from './dispatch/automation-launch-steps'
import { resolveWorktreeAddTimeoutMs } from '../git/worktrees/worktree-operation-options'
import type { AutomationRun } from '../../shared/automations/history/automation-run'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  agentIdentityDispatcher,
  bot,
  failThenWake,
  hold,
  storeWith
} from './automation-launch.test-fixture'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(`encrypted:${plaintext}`, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8').slice('encrypted:'.length)
  }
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
    const { store, automation } = await storeWith({
      bot: { botId: bot.id, runsIn: 'chat', resultsTo: 'chat' }
    })
    const started = hold(undefined)
    const host = {
      deps: {
        store: {
          getConversation: () => ({ provider: bot.agent, sessionId: 'home-chat' }),
          requireWritableRecord: () => ({ lease: { runtimeFence: 1 } })
        }
      },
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
        params.admitting?.()
        params.admitted?.()
        const clientMessageId = params.envelope.clientOperationId
        return {
          ok: true,
          value: { clientMessageId, submission: { clientMessageId, dispatchState: 'pending' } }
        }
      },
      // The idle Chat's agent starts after the run's limit.
      waitForSendSettlement: async () => {
        await started.held
        return { ok: true, value: undefined }
      }
    }
    const chats = botChatSessions({
      bots: { list: () => [bot], setChatSession: async () => bot },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the Chat send reads only getConversation, requireWritableRecord, send and waitForSendSettlement
      host: async () => host as unknown as BotChatHost,
      createChat: async () => {},
      showTab: async () => {},
      closeChat: async () => ({ stopped: true }),
      dropUnreadMail: async () => {}
    })
    const { dispatcher, results } = agentIdentityDispatcher(chats)
    const service = new AutomationService(store, { botDispatcher: dispatcher })

    const run = await failThenWake(
      service,
      store,
      automation.id,
      STRUCTURED_AGENT_SESSION_START_WAIT_MS,
      started.release
    )

    expect(run).toMatchObject({ status: 'completed', chatSessionId: 'home-chat' })
    expect(results.couldNotStart).not.toHaveBeenCalled()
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
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a new-workspace launch and its setup lookup read only these
    const runtime = {
      createManagedWorktree: async () => ({
        worktree: { id: 'r1::wt2', displayName: 'wt2' },
        startupTerminal: { handle: 'terminal-1', paneKey: 'tab-1:1' }
      }),
      showManagedWorktree: () => new Promise(() => {}),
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

    const run = await failThenWake(
      service,
      store,
      automation.id,
      resolveWorktreeAddTimeoutMs() + TERMINAL_AGENT_START_LIMIT_MS,
      () => {}
    )

    expect(run).toMatchObject({ status: 'dispatched', workspaceId: 'r1::wt2' })
    service.stop()
  })
})
