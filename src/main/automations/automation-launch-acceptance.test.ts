// A run's launch counts as taken the moment its agent has the prompt: the chat's journal admitted it,
// or its terminal started. A send its limit outran is never admitted after the run already failed.
import { closeTestStores, testState } from '../persistence/persistence-test-harness'
import { afterEach, assert, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import spanish from '../../../mobile/src/i18n/locales/es.json'
import { createOrcaI18n, type OrcaI18n } from '#shared/i18n/orca-i18n-instance'
import { refuse } from '#shared/agent-session/failures/agent-session-wire-refusals'
import { automationRunCodedError } from '#shared/automations/history/automation-run-failure-copy'
import { runAutomationLaunch } from './dispatch/automation-launch-runner'
import {
  AutomationRetryableStartError,
  AutomationRunLaunchError,
  type AutomationLaunch
} from './launch/automation-launch'
import { BotSessionRefusedError } from '../bots/chats/bot-session-refused-error'
import { chatThatTookIt } from '../bots/runs/bot-automation-sessions'
import { KeptProviderRelayUnreachableError } from '../provider-relay/provider-relay-kept-rebind'
import { AutomationService } from './automation-service'
import { launchAutomationChatAgent } from './launch/automation-chat-agent-launch'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { STRUCTURED_AGENT_SESSION_START_WAIT_MS } from '../native-chat/agent-session-wire/delivery/structured-agent-session-send-settlement'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { failThenWake, hold, storeWith } from './automation-launch.test-fixture'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(`encrypted:${plaintext}`, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8').slice('encrypted:'.length)
  }
}))
// A group room run's one turn, the member session the automation names.
vi.mock('../bots/groups/bot-group-turn-reservation', () => ({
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

// The phone formatter belongs to a separate TypeScript project.
const { automationRunErrorText } = await vi.importActual<{
  automationRunErrorText: (run: AutomationRun, t: OrcaI18n['translate']) => string | null
}>('../../../mobile/src/automations/automation-run-presentation')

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
    reads: { revealSession: () => new Promise(() => {}) }
  } as unknown as Parameters<typeof setStructuredAgentSessionHost>[0]
  setStructuredAgentSessionHost(host)
  return committed
}

async function reusedChatService(locked = false) {
  const { store, automation } = await storeWith({
    launchSetupPatch: { surface: 'chat' },
    reuseSession: true
  })
  const previous: AutomationRun = {
    ...store.parts.automations.createAutomationRun(
      automation,
      Date.parse('2026-11-30T09:00:00Z'),
      'scheduled'
    ),
    sessionKind: 'chat',
    chatSessionId: 'chat-1'
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: chat reuse reads only these before its send
  const runtime = {
    parts: {
      catalog: {
        resolveManagedTerminalWorkspaceTarget: async () => ({
          scope: { type: 'worktree', id: 'r1::wt1' },
          managedWorktree: { id: 'r1::wt1' }
        })
      },
      host: {
        openAgentSessionRecordStore: async () => ({
          readOnly: false,
          selectWritableRecord: () => ({ kind: locked ? 'unreadable' : 'writable' }),
          chatMove: () => (locked ? { state: 'locked' } : undefined),
          isSessionUnreadable: () => false,
          getConversation: () => ({
            provider: 'claude',
            location: { workspaceId: 'r1::wt1' },
            currentFence: 1
          })
        })
      },
      chatHost: { ensureStructuredAgentSessionHost: async () => {} }
    }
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

  it.each(['chat', 'terminal'] as const)(
    'holds a manual %s run until the first window',
    async (surface) => {
      const { store, automation } = await storeWith({ launchSetupPatch: { surface } })
      let ready = false
      const service = new AutomationService(store, {
        allowRemoteHostScheduling: true,
        terminalLauncher: {
          available: () => ready,
          launch: async () => ({ workspaceId: 'r1::wt1', terminalSessionId: 't1' })
        },
        chatDispatcher: async () => ({
          workspaceId: 'r1::wt1',
          sessionKind: 'chat',
          chatSessionId: 'c1',
          terminalSessionId: null
        })
      })
      service.start({ waitForWindow: true })
      try {
        const run = await service.runNow(automation.id)
        const status = () =>
          store.listAutomationRuns(automation.id).find((r) => r.id === run.id)?.status
        await service.runInAutomationLane(automation.id, async () => {})
        expect(status()).toBe('pending')
        ready = true
        service.onWindowGraphReady()
        service.onWindowGraphReady()
        await vi.waitFor(() => expect(status()).toBe('dispatched'))
      } finally {
        service.stop()
      }
    }
  )

  it('keeps a move refusal translatable when the phone reads the failed run', async () => {
    const committed = reusedChatHost(Promise.resolve(), Promise.resolve())
    const { store, automation, service } = await reusedChatService(true)
    try {
      const run = await service.runNow(automation.id)
      const failed = await vi.waitFor(() => {
        const saved = store.listAutomationRuns(automation.id).find((entry) => entry.id === run.id)
        assert(saved)
        expect(saved.status).toBe('dispatch_failed')
        return saved
      })
      expect(committed).toEqual([])
      expect(failed.errorCode).toBe('chatMoveInProgress')
      const { i18n, translate } = createOrcaI18n({
        englishResources: {},
        loadCatalog: async () => spanish
      })
      await i18n.changeLanguage('es')
      expect(automationRunErrorText(failed, translate)).toBe(
        spanish.automations.runFailures.chatMoveInProgress
      )
    } finally {
      service.stop()
    }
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

  it('codes typed launch, delivery, and completion causes while leaving opaque exceptions uncoded and mobile copy unchanged', async () => {
    const runWith = async (dispatcher: () => Promise<AutomationLaunch>) => {
      const updates: Record<string, unknown>[] = []
      const run = {
        id: 'r-1',
        automationId: 'a-1',
        title: 't',
        scheduledFor: 1_000,
        status: 'dispatching' as const,
        trigger: 'scheduled' as const,
        workspaceId: 'ws',
        sessionKind: 'chat' as const,
        chatSessionId: null,
        terminalSessionId: null,
        outputSnapshot: null,
        usage: null,
        error: null,
        startedAt: 1_000,
        dispatchedAt: null,
        createdAt: 1_000
      }
      await runAutomationLaunch({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runner reads only these automation fields.
        automation: {
          id: 'a-1',
          name: 'a',
          workspaceId: 'ws',
          surface: 'chat',
          agentId: 'claude',
          prompt: 'hi',
          enabled: true,
          dtstart: 1_000
        } as never,
        run,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runner reads only target shape.
        target: { ok: true, bot: { id: 'b' } } as never,
        dispatcher,
        transition: (result) => {
          const next = { ...run, ...result }
          updates.push(next)
          return { applied: true, run: Promise.resolve(next as never) }
        },
        runPrecheck: async () => null,
        finishPrecheck: async () => {},
        markDispatchResult: async (result) => {
          const next = { ...run, ...result }
          updates.push(next)
          return next as never
        },
        watchRun: () => {},
        isDispatching: () => true,
        trackCompletion: () => () => {}
      })
      await Promise.resolve()
      await Promise.resolve()
      return updates.at(-1)!
    }

    expect(
      await runWith(async () => {
        chatThatTookIt({
          sessionId: 'c1',
          fingerprint: 'f',
          outcome: {
            kind: 'refused',
            refusal: refuse(
              'agent_session_operation_capacity',
              { reason: 'operationCapacity' },
              'busy'
            )
          }
        })
        throw new Error('unreachable')
      })
    ).toMatchObject({
      status: 'dispatch_failed',
      errorCode: 'transientStartFailure',
      notStarted: true,
      retryableStartFailure: true
    })
    expect(
      await runWith(async () => {
        throw new BotSessionRefusedError(
          'claude',
          refuse('agent_session_operation_invalid', { reason: 'notSignedIn' }, 'Sign in.')
        )
      })
    ).toMatchObject({ status: 'dispatch_failed', errorCode: 'agentAuthFailed' })
    expect(
      await runWith(async () => {
        throw new KeptProviderRelayUnreachableError('chat-1')
      })
    ).toMatchObject({
      status: 'dispatch_failed',
      errorCode: 'providerRelayUnreachable',
      retryableStartFailure: true
    })
    expect(
      await runWith(async () => {
        throw new AutomationRetryableStartError('try again')
      })
    ).toMatchObject({
      status: 'dispatch_failed',
      errorCode: 'transientStartFailure',
      retryableStartFailure: true
    })
    expect(
      (
        await runWith(async () => {
          throw new Error('opaque launch error')
        })
      ).errorCode
    ).toBeUndefined()
    expect(
      await runWith(async () => ({
        workspaceId: 'ws',
        terminalSessionId: 'tab',
        terminalPaneKey: 'tab:1',
        delivery: Promise.resolve(automationRunCodedError('terminalClosedByUser', 'closed'))
      }))
    ).toMatchObject({
      status: 'dispatch_failed',
      errorCode: 'terminalClosedByUser',
      error: 'closed'
    })
    expect(
      await runWith(async () => ({
        workspaceId: 'ws',
        terminalSessionId: null,
        sessionKind: 'chat',
        chatSessionId: 'c1',
        completion: Promise.reject(
          new AutomationRunLaunchError(automationRunCodedError('observationStopped', 'stopped'))
        )
      }))
    ).toMatchObject({
      status: 'dispatch_failed',
      errorCode: 'observationStopped',
      error: 'stopped'
    })
    expect(
      (
        await runWith(async () => ({
          workspaceId: 'ws',
          terminalSessionId: null,
          sessionKind: 'chat',
          chatSessionId: 'c1',
          completion: Promise.reject(new Error('opaque completion error'))
        }))
      ).errorCode
    ).toBeUndefined()

    // Mobile renders identical Spanish blocked copy with and without the extra code.
    const { i18n, translate } = createOrcaI18n({
      englishResources: {},
      loadCatalog: async () => spanish
    })
    await i18n.changeLanguage('es')
    const blocked = 'Automation agent is blocked: codex-trust-workspace.'
    expect(
      automationRunErrorText(
        { error: blocked, errorCode: 'agentBlockedTrust' } as AutomationRun,
        translate
      )
    ).toBe(automationRunErrorText({ error: blocked } as AutomationRun, translate))
  })
})
