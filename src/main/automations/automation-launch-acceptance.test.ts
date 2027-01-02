// A run's launch counts as taken the moment its agent has the prompt: the chat's journal admitted it,
// or its terminal started. A send its limit outran is never admitted after the run already failed.
import { closeTestStores, testState } from '../persistence/persistence-test-harness'
import { afterEach, assert, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type * as Os from 'node:os'
import spanish from '../../../mobile/src/i18n/locales/es.json'
import { createOrcaI18n, type OrcaI18n } from '#shared/i18n/orca-i18n-instance'
import { AutomationService } from './automation-service'
import { launchAutomationChatAgent } from './launch/automation-chat-agent-launch'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { STRUCTURED_AGENT_SESSION_START_WAIT_MS } from '../native-chat/agent-session-wire/delivery/structured-agent-session-send-settlement'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { failThenWake, hold, storeWith } from './automation-launch.test-fixture'
import { reuseAutomationChat } from './launch/automation-chat-session-reuse'
import { createAutomationLaunchGate } from './launch/automation-launch-gate'
import { setAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { _resetSecretStoreForTests, setSecretStore } from '#shared/secure-storage/secret-store'
import {
  addEndpointProfile,
  updateEndpointProfile
} from '../endpoint-profiles/endpoint-profile-commands'
import { chatEndpointProfileEnv } from '../endpoint-profiles/endpoint-profile-launch-env'
import { resetEndpointProfileSessionBindingsForTests } from '../endpoint-profiles/endpoint-profile-session-binding'
import { runUnattendedLaunch } from '../endpoint-profiles/unattended-launch-scope'
import { assertQueuedAutomationPromptAllowed } from './launch/automation-queued-prompt-access'
import { automationRunOperationId } from './launch/automation-run-operation'
import { resolveChatAutomationRun } from './observation/automation-chat-run-observation'
import {
  QueuedMessageAdmissionUnavailableError,
  QueuedMessageWithdrawnError
} from '../native-chat/agent-session-journal/queued-messages/queued-message-consume-error'

const homeState = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof Os>()
  return { ...actual, homedir: () => homeState.dir || actual.homedir() }
})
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
function reusedChatHost(journal: () => Promise<unknown>, afterCommit: Promise<unknown>) {
  const committed: string[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: chat reuse calls only send and revealSession on the host
  const host = {
    send: async (
      _caller: unknown,
      params: { beforeRun?: () => void; admitting?: () => void; admitted?: () => void }
    ) => {
      params.beforeRun?.()
      await journal()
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
  return { store, automation, service, runtime, previous }
}

/** Chat `chat-1` started by an automation on a profile open to automations, holding its key. */
async function chatOnOpenProfile() {
  homeState.dir = testState.dir
  setAppEnvironment({
    getPath: () => testState.dir,
    getAppPath: () => testState.dir,
    getVersion: () => '0.0.0',
    isPackaged: () => true,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
  setSecretStore({
    isEncryptionAvailable: () => true,
    encryptString: (plaintext) => Buffer.from(`sealed:${plaintext}`, 'utf8'),
    decryptString: (ciphertext) => ciphertext.toString('utf8').slice('sealed:'.length),
    describeProtectionGap: () => null
  })
  resetEndpointProfileSessionBindingsForTests()
  const key = 'sk-ant-0123456789abcdef0123456789abcdef'
  const { profiles } = await addEndpointProfile({
    label: 'Plan',
    protocol: 'anthropic',
    baseUrl: 'http://127.0.0.1:4000/anthropic',
    apiKey: key,
    agents: ['claude']
  })
  const id = profiles.at(-1)!.id
  await updateEndpointProfile({ id, allowAutomations: true })
  const settings = { activeEndpointProfileIds: { claude: id } }
  const started = await runUnattendedLaunch(() =>
    chatEndpointProfileEnv('claude', settings, { bot: false, sessionId: 'chat-1' })
  )
  expect(started.ANTHROPIC_AUTH_TOKEN).toBe(key)
  return id
}

/** The drain's claim of a queued card, retried while its guard reads profile access. */
async function claimQueuedCard(
  sessionId: string,
  messageId: string,
  runs: () => readonly Pick<AutomationRun, 'id' | 'createdAt'>[]
): Promise<'claimed'> {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    try {
      assertQueuedAutomationPromptAllowed(sessionId, messageId, runs)
      return 'claimed'
    } catch (error) {
      if (!(error instanceof QueuedMessageAdmissionUnavailableError)) {
        throw error
      }
    }
    await new Promise((resolve) => setImmediate(resolve))
  }
  throw new Error('profile access was never read')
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
    homeState.dir = ''
    _resetSecretStoreForTests()
    resetEndpointProfileSessionBindingsForTests()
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
    const committed = reusedChatHost(() => Promise.resolve(), Promise.resolve())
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

  it('retains skipped setup review when terminal prompt delivery fails', async () => {
    const { store, automation } = await storeWith({
      workspaceMode: 'new_per_run',
      setupDecision: 'run',
      setupTrustHash: 'a'.repeat(64)
    })
    const service = new AutomationService(store, {
      terminalLauncher: {
        available: () => true,
        launch: async () => ({
          workspaceId: 'r1::wt-new',
          terminalSessionId: 't1',
          setupSkippedReason: 'setup-changed',
          setupSkippedContent: { contentHash: 'b'.repeat(64), scriptContent: 'npm ci' },
          delivery: Promise.resolve({ error: 'Prompt not delivered' })
        })
      }
    })
    try {
      const run = await service.runNow(automation.id)
      const failed = await vi.waitFor(() => {
        const saved = store.listAutomationRuns(automation.id).find((entry) => entry.id === run.id)
        assert(saved)
        expect(saved.status).toBe('dispatch_failed')
        return saved
      })
      expect(failed.error).toBe('Prompt not delivered')
      expect(failed.setupSkippedReason).toBe('setup-changed')
      expect(failed.setupSkippedContent).toEqual({
        contentHash: 'b'.repeat(64),
        scriptContent: 'npm ci'
      })
    } finally {
      service.stop()
    }
  })

  it("never admits a reused chat's prompt once its limit ran out while the journal was busy", async () => {
    const journal = hold(undefined)
    const committed = reusedChatHost(journal.wait, Promise.resolve())
    const { store, automation, service } = await reusedChatService()

    const failed = await failThenWake(
      service,
      store,
      automation.id,
      STRUCTURED_AGENT_SESSION_START_WAIT_MS,
      journal
    )

    expect(failed).toMatchObject({ status: 'dispatch_failed', errorCode: 'chatDidNotTakeRun' })
    expect(committed).toEqual([])
    service.stop()
  })
  it('never prompts a reused chat whose process holds a profile key since closed to automations', async () => {
    const id = await chatOnOpenProfile()
    await updateEndpointProfile({ id, allowAutomations: false })
    const sent: string[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: chat reuse calls only send and revealSession on the host
    const host = {
      send: async (_caller: unknown, params: { sessionId: string }) => {
        sent.push(params.sessionId)
        return { ok: true }
      },
      reads: { revealSession: async () => {} }
    } as unknown as Parameters<typeof setStructuredAgentSessionHost>[0]
    setStructuredAgentSessionHost(host)
    const { store, automation, runtime, previous } = await reusedChatService()
    const run = store.parts.automations.createAutomationRun(automation, Date.now(), 'scheduled')

    const reused = await runUnattendedLaunch(() =>
      reuseAutomationChat(runtime, {
        automation,
        run,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: chat reuse never reads the target
        target: {} as Parameters<typeof reuseAutomationChat>[1]['target'],
        runs: [previous],
        gate: createAutomationLaunchGate(() => true)
      })
    )

    expect(reused).toBeNull()
    expect(sent).toEqual([])
  })

  it('withdraws a queued automation prompt once its profile is closed before the claim', async () => {
    const id = await chatOnOpenProfile()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: chat reuse calls only send and revealSession on the host
    const host = {
      send: async (_caller: unknown, params: { clientOperationId: string }) => ({
        ok: true,
        value: {
          clientMessageId: params.clientOperationId,
          queued: { messageId: params.clientOperationId, position: 1, state: 'waiting' }
        }
      }),
      reads: { revealSession: async () => {} }
    } as unknown as Parameters<typeof setStructuredAgentSessionHost>[0]
    setStructuredAgentSessionHost(host)
    const { store, automation, runtime, previous } = await reusedChatService()
    const run = store.parts.automations.createAutomationRun(automation, Date.now(), 'scheduled')
    const reused = await runUnattendedLaunch(() =>
      reuseAutomationChat(runtime, {
        automation,
        run,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: chat reuse never reads the target
        target: {} as Parameters<typeof reuseAutomationChat>[1]['target'],
        runs: [previous],
        gate: createAutomationLaunchGate(() => true)
      })
    )
    expect(reused).toMatchObject({ chatSessionId: 'chat-1' })
    const messageId = automationRunOperationId(run, 'reuse-send')

    await updateEndpointProfile({ id, allowAutomations: false })

    const runs = () => store.getAutomationRunsSnapshot()
    await expect(claimQueuedCard('chat-1', messageId, runs)).rejects.toBeInstanceOf(
      QueuedMessageWithdrawnError
    )
    // The card's in-memory mark is gone now, as after a restart or a refused Send: run history keeps it.
    await expect(claimQueuedCard('chat-1', messageId, runs)).rejects.toBeInstanceOf(
      QueuedMessageWithdrawnError
    )
    await expect(claimQueuedCard('chat-1', 'persons-own-prompt', runs)).resolves.toBe('claimed')
    expect(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a withdrawn prompt reads only the snapshot's submissions
      resolveChatAutomationRun({ items: [], submissions: [] } as never, messageId, 'Claude', {
        clientMessageId: messageId,
        queued: { messageId, position: 1, state: 'withdrawn' }
      }).observation
    ).toMatchObject({ status: 'dispatch_failed', errorCode: 'endpointProfileClosedToAutomations' })
  })
})
