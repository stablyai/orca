// A run's launch counts as taken the moment its agent has the prompt: the chat's journal admitted it,
// or its terminal started. A send its limit outran is never admitted after the run already failed.
import { closeTestStores, testState } from '../persistence/persistence-test-harness'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AutomationService } from './automation-service'
import { launchAutomationChatAgent } from './launch/automation-chat-agent-launch'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { STRUCTURED_AGENT_SESSION_START_WAIT_MS } from '../native-chat/agent-session-wire/delivery/structured-agent-session-send-settlement'
import type { AutomationRun } from '../../shared/automations/history/automation-run'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { bot, failThenWake, hold, storeWith } from './automation-launch.test-fixture'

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

const wsl = vi.hoisted((): { blocked: { distro: string; state: 'stopped' } | null } => ({
  blocked: null
}))
vi.mock('../wsl/filesystem/wsl-unc-access-gate', async (actual) => ({
  ...(await actual<object>()),
  blockedWslDistroForPath: async () => wsl.blocked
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
    reads: { revealSession: () => new Promise(() => {}) }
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

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-automations-acceptance-test-'))
  vi.useFakeTimers({
    toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'performance']
  })
  vi.setSystemTime(new Date('2026-11-30T09:31:00Z'))
})

afterEach(async () => {
  wsl.blocked = null
  setStructuredAgentSessionHost(null)
  await closeTestStores()
  vi.useRealTimers()
  vi.restoreAllMocks()
  rmSync(testState.dir, { recursive: true, force: true })
})

describe('a launch counts as taken once its agent has the prompt', () => {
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
})

describe('stopped WSL distro refusal', () => {
  it('refuses and folds event runs without reserving the gate, while Run now still dispatches', async () => {
    const { store, automation } = await storeWith({
      bot: { botId: bot.id, runsIn: 'chat', resultsTo: 'chat' },
      on: [{ id: 'ci', source: 'github', event: 'ci_finished', subject: 'acme/app#1' }]
    })
    const botDispatcher = vi.fn(async () => ({ workspaceId: 'f1', terminalSessionId: null }))
    const service = new AutomationService(store, { botDispatcher })
    const base = { triggerId: 'ci', source: 'github', event: 'ci_finished' } as const
    const ci = (key: string) => ({ ...base, key, occurredAt: Date.now() })
    const [reserve, created] = [vi.fn(async () => ({ event: ci('ci-1'), runId: 'r1' })), vi.fn()]
    const runs = () => store.listAutomationRuns(automation.id)

    wsl.blocked = { distro: 'Ubuntu', state: 'stopped' }
    await service.runForEvent(automation.id, ci('ci-1'), { reserve, created })
    await service.runForEvent(automation.id, ci('ci-2'), { reserve, created })
    expect(runs()).toEqual([
      expect.objectContaining({
        status: 'skipped_unavailable',
        errorCode: 'wslDistroStopped',
        errorParams: { distro: 'Ubuntu' },
        occurrenceCount: 2
      })
    ])
    expect(reserve).not.toHaveBeenCalled()
    expect(created).not.toHaveBeenCalled()
    expect(botDispatcher).not.toHaveBeenCalled()

    const manual = await service.runNow(automation.id)
    await vi.waitFor(
      () => expect(runs().find((r) => r.id === manual.id)?.status).toBe('dispatched'),
      { timeout: 10_000 }
    )
    service.stop()
  })
})
