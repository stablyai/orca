// A run's launch counts as taken the moment its agent has the prompt: the chat's journal admitted it,
// or its terminal started. A send its limit outran is never admitted after the run already failed.
import { closeTestStores, testState } from '../persistence/persistence-test-harness'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AutomationService } from './automation-service'
import { launchAutomationChatAgent } from './launch/automation-chat-agent-launch'
import { createAutomationLaunchGate } from './launch/automation-launch-gate'
import { launchAgentOnHost } from '../runtime/rpc/methods/agent-launch/agent-launch'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { STRUCTURED_AGENT_SESSION_START_WAIT_MS } from '../native-chat/agent-session-wire/delivery/structured-agent-session-send-settlement'
import type { AutomationRun } from '../../shared/automations/history/automation-run'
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
vi.mock('../runtime/rpc/methods/agent-launch/agent-launch', () => ({
  launchAgentOnHost: vi.fn()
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
          selectWritableRecord: () => ({ kind: 'writable' }),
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

describe('a chat launch records its automation on fresh chats only', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-automations-launch-policy-test-'))
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('passes the automation id for a fresh non-bot chat and omits it for a reused chat', async () => {
    const launchResult = {
      worktreeId: 'r1::wt1',
      outcome: { kind: 'structured' as const, sessionId: 'chat-1', handle: 'tab-1' },
      receipt: {
        mode: 'structured' as const,
        preferred: 'structured' as const,
        reason: 'requested' as const,
        detail: 'structured'
      },
      prompt: { delivery: 'submit' as const, outcome: 'journaled' as const, messageId: 'm1' }
    }
    vi.mocked(launchAgentOnHost).mockResolvedValue(launchResult)
    const runtime = {
      openAgentSessionRecordStore: async () => {
        throw new Error('no stored chats')
      },
      ensureStructuredAgentSessionHost: async () => {},
      showManagedWorktree: async () => {
        throw new Error('no display name')
      }
    } as unknown as OrcaRuntimeService
    const { store, automation } = await storeWith()
    const run = store.parts.automations.createAutomationRun(
      automation,
      Date.parse('2026-11-30T09:00:00Z'),
      'scheduled'
    )
    const request = {
      automation,
      run,
      target: { ok: true as const, cwd: '/repo', repo: store.getRepos()[0]! },
      runs: [],
      gate: createAutomationLaunchGate(() => true)
    }

    await launchAutomationChatAgent(runtime, request)
    expect(vi.mocked(launchAgentOnHost).mock.calls[0]![2]).toMatchObject({
      automationId: automation.id
    })

    vi.mocked(launchAgentOnHost).mockClear()
    await launchAutomationChatAgent(runtime, {
      ...request,
      automation: { ...automation, reuseSession: true },
      gate: createAutomationLaunchGate(() => true)
    })
    expect(vi.mocked(launchAgentOnHost).mock.calls[0]![2]).not.toHaveProperty('automationId')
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
