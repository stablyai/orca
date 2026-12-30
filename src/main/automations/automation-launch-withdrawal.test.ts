// A run whose launch step timed out has already failed and let the next run go. Whatever its launch
// path was still waiting on must not start an agent, send the prompt, or post once it wakes.
import { closeTestStores, testState } from '../persistence/persistence-test-harness'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AutomationService } from './automation-service'
import { DaemonCreateCanceledError } from '../daemon/protocol/daemon-errors'
import { AgentTerminalLaunches } from '../runtime/terminal/launch/agent-terminal-launches'
import { botChatSessions, type BotChatHost } from '../bots/chats/bot-chat-session'
import { launchAutomationTerminalAgent } from './launch/automation-terminal-launch'
import { STRUCTURED_AGENT_SESSION_START_WAIT_MS } from '../native-chat/agent-session-wire/delivery/structured-agent-session-send-settlement'
import { TERMINAL_AGENT_START_LIMIT_MS } from './dispatch/automation-launch-steps'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { RuntimeLocalWorktreeTerminalPorts } from '../runtime/workspaces/startup/runtime-local-worktree-terminal-startup'
import { CreatedWorktreeTerminals } from '../runtime/workspaces/startup/created-worktree-terminals'
import { deliverStartupFollowupPrompt } from '../runtime/workspaces/startup/runtime-worktree-startup-readiness'
import { resolveWorktreeAddTimeoutMs } from '../git/worktrees/worktree-operation-options'
import {
  agentIdentityDispatcher,
  bot,
  failThenWake,
  hold,
  storeWith
} from './automation-launch.test-fixture'
// Loaded up front: the code under test imports it lazily, and a cold load outlasts the wait.
import './launch/automation-chat-agent-launch'
import '../runtime/rpc/methods/structured-sessions/creation/structured-agent-session-create'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(`encrypted:${plaintext}`, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8').slice('encrypted:'.length)
  }
}))

// A group-room run reserves its turns before posting; the room here has none to reserve.
vi.mock('../bots/groups/bot-group-turn-reservation', () => ({
  reserveGroupTurns: async () => ({ turns: [], contexts: [] })
}))
// The restart test runs the runtime wiring with its runtime-only parts stubbed.
const restart = vi.hoisted(() => {
  const alerts: string[] = []
  return { alerts }
})
vi.mock('../bots/automations/bot-could-not-finish', async (actual) => ({
  ...(await actual<object>()),
  runtimeBotRunsNotLaunched: () => (automation: { name: string }) =>
    restart.alerts.push(automation.name)
}))
vi.mock('./bot-automation-service-wiring', () => ({
  bindBotAutomations: () => {},
  botAutomationServiceOptions: () => ({})
}))
vi.mock('./observation/self-sent-run-restart-recovery', () => ({
  selfSentRunReceipt: async () => null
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

describe('a launch step that timed out is withdrawn', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-automations-withdrawal-test-'))
    vi.useFakeTimers({
      toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'performance']
    })
    vi.setSystemTime(new Date('2026-11-30T09:31:00Z'))
    restart.alerts.length = 0
  })

  afterEach(async () => {
    await closeTestStores()
    vi.useRealTimers()
    vi.restoreAllMocks()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it("never sends into the agent's Chat once a send queued in its host runs late", async () => {
    const { store, automation } = await storeWith({
      bot: { botId: bot.id, runsIn: 'chat', resultsTo: 'chat' }
    })
    const queued = hold(undefined)
    const sent: string[] = []
    const host = {
      deps: {
        store: {
          getConversation: () => ({ provider: bot.agent, sessionId: 'home-chat' }),
          requireWritableRecord: () => ({ lease: { runtimeFence: 1 } })
        }
      },
      // Another mutation of this session runs first; the run's send waits behind it.
      send: async (_caller: unknown, params: { beforeRun?: () => void | Promise<void> }) => {
        await queued.held
        await params.beforeRun?.()
        sent.push('prompt')
        return { ok: true, result: { status: 'sent', clientMessageId: 'm1' } }
      },
      waitForSendSettlement: async () => ({ status: 'sent' })
    }
    const chats = botChatSessions({
      bots: { list: () => [bot], setHome: async () => bot },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the Chat send reads only getConversation, requireWritableRecord, send and waitForSendSettlement
      host: async () => host as unknown as BotChatHost,
      createChat: async () => {},
      showTab: async () => {},
      closeChat: async () => ({ stopped: true }),
      moveRunChat: async () => {},
      dropUnreadMail: async () => {}
    })
    const { dispatcher, results } = agentIdentityDispatcher(chats)
    const service = new AutomationService(store, { botDispatcher: dispatcher })

    const failed = await failThenWake(
      service,
      store,
      automation.id,
      STRUCTURED_AGENT_SESSION_START_WAIT_MS,
      queued.release
    )

    expect(failed).toMatchObject({ status: 'dispatch_failed', errorCode: 'chatDidNotTakeRun' })
    expect(sent).toEqual([])
    expect(results.deliver).not.toHaveBeenCalled()
    service.stop()
  })

  it("never starts a new workspace's agent, its setup tabs or its prompt once the workspace finishes late", async () => {
    const { store, automation } = await storeWith({ workspaceMode: 'new_per_run' })
    const created = hold(undefined)
    const createSignals: (AbortSignal | undefined)[] = []
    const terminalSignals: (AbortSignal | undefined)[] = []
    const provisionSignals: (AbortSignal | undefined)[] = []
    const readinessReads = vi.fn(() => 'pty-1')
    // The workspace's own terminal startup, through the ports a real create uses.
    const portsHost = {
      getPtyController: () => ({ spawn: () => {} }),
      createTerminal: async (_selector: string, options: { signal?: AbortSignal }) => {
        terminalSignals.push(options.signal)
        return { handle: 'terminal-1' }
      },
      deliverStartupFollowup: (
        handle: string,
        followup: { agent: 'claude'; prompt: string },
        options: { signal?: AbortSignal }
      ) =>
        deliverStartupFollowupPrompt(
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an aborted delivery returns before reading the runtime
          {} as Parameters<typeof deliverStartupFollowupPrompt>[0],
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: delivery reads the host's pty first; nothing else is reached
          { getPtyId: readinessReads } as unknown as Parameters<
            typeof deliverStartupFollowupPrompt
          >[1],
          handle,
          followup,
          options
        ),
      provisionTerminals: async (options: { signal?: AbortSignal }) => {
        provisionSignals.push(options.signal)
        return { setupSpawned: false, setupTerminalHandle: null }
      }
    }
    type Ports = RuntimeLocalWorktreeTerminalPorts
    type PortsHost = ConstructorParameters<typeof CreatedWorktreeTerminals>[0]
    type TerminalOptions = Parameters<Ports['createTerminal']>[1]
    type Followup = Parameters<Ports['sendFollowup']>[1]
    type Terminal = Parameters<Ports['sendFollowup']>[2]
    type ProvisionArgs = Parameters<Ports['provision']>[0]
    // Only what each port reads here: the test checks the launch's signal reaches it.
    type TerminalPorts = {
      createTerminal: (selector: string, options: Partial<TerminalOptions>) => Promise<unknown>
      sendFollowup: (handle: string, followup: Followup, terminal: Partial<Terminal>) => void
      provision: (options: Pick<ProvisionArgs, 'worktreeSelector'>) => Promise<unknown>
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host answers everything these ports read
    const terminals = new CreatedWorktreeTerminals(portsHost as unknown as PortsHost)
    const portsFor = (args: { signal?: AbortSignal }) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrows only what callers here must pass
      terminals.portsFor(args, () => {}) as unknown as TerminalPorts
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a new-workspace launch reads only createManagedWorktree here
    const runtime = {
      parts: {
        workspaceCreation: {
          createManagedWorktree: async (args: { signal?: AbortSignal }) => {
            createSignals.push(args.signal)
            await created.held
            const ports = portsFor(args)
            await ports.createTerminal('id:r1::wt2', {})
            ports.sendFollowup('terminal-1', { agent: 'claude', prompt: 'Check' }, {})
            await ports.provision({ worktreeSelector: 'id:r1::wt2' })
            return new Promise(() => {})
          }
        }
      }
    } as unknown as OrcaRuntimeService
    const service = new AutomationService(store, {
      terminalLauncher: {
        launch: (request) => launchAutomationTerminalAgent(runtime, { ...request, runs: [] }),
        available: () => true
      }
    })

    const failed = await failThenWake(
      service,
      store,
      automation.id,
      resolveWorktreeAddTimeoutMs() + TERMINAL_AGENT_START_LIMIT_MS,
      created.release
    )

    expect(failed).toMatchObject({
      status: 'dispatch_failed',
      errorCode: 'newWorkspaceDidNotStart'
    })
    // Each spawn gets the aborted signal, which terminal creation checks before it spawns.
    expect(
      [...createSignals, ...terminalSignals, ...provisionSignals].map((x) => x?.aborted)
    ).toEqual([true, true, true])
    expect(readinessReads).not.toHaveBeenCalled()
    service.stop()
  })

  describe("an existing workspace's terminal", () => {
    async function scheduledTerminal(first: 'waits to ask' | 'asks, then waits' | 'is canceled') {
      const { store, automation } = await storeWith()
      const slow = hold(undefined)
      const requested: string[] = []
      const worktree = { id: 'r1::wt1', repoId: 'r1', path: '/repo', hostId: 'local' }
      const terminalHost = {
        getStore: () => store,
        createTerminal: async (
          _selector: string,
          options: {
            onBeforeProviderSpawn?: () => void
            onStartupPromptCarry?: (carried: boolean) => void
          }
        ) => {
          if (first === 'waits to ask') {
            await slow.held
          }
          options.onBeforeProviderSpawn?.()
          requested.push('claude')
          options.onStartupPromptCarry?.(true)
          if (first === 'is canceled' && requested.length === 1) {
            throw new DaemonCreateCanceledError('Request createOrAttach timed out after 30000ms')
          }
          if (first === 'asks, then waits') {
            await slow.held
          }
          return { handle: 'term-1', tabId: 'tab-1', paneKey: 'pane-1', ptyId: 'pty-1' }
        }
      }
      type LaunchArgs = ConstructorParameters<typeof AgentTerminalLaunches>
      const launches = new AgentTerminalLaunches(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a launch with a resolved workspace and a carried prompt reads only these
        terminalHost as unknown as LaunchArgs[0],
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: run facts are read only for a typed follow-up
        {} as LaunchArgs[1]
      )
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a launch in an existing workspace reads only these parts
      const runtime = {
        parts: {
          catalog: {
            resolveManagedTerminalWorkspaceTarget: async () => ({
              scope: { folderWorkspace: null },
              managedWorktree: worktree
            })
          },
          launches: {
            launchAgentTerminal: (...args: Parameters<AgentTerminalLaunches['launch']>) =>
              launches.launch(...args)
          }
        }
      } as unknown as OrcaRuntimeService
      const service = new AutomationService(store, {
        terminalLauncher: {
          launch: (request) => launchAutomationTerminalAgent(runtime, { ...request, runs: [] }),
          available: () => true
        }
      })
      const latest = () => store.listAutomationRuns(automation.id)[0]
      const spread = store.parts.automations.getAutomationScheduleSpreadMs(
        automation,
        automation.nextRunAt
      )
      vi.setSystemTime(automation.nextRunAt + spread)
      service.start()
      // The dispatch module loads lazily, outside fake time.
      await vi.waitFor(() => expect(requested.length || latest()?.status).toBeTruthy(), {
        timeout: 10_000
      })
      await vi.waitFor(() => expect(latest()?.status).not.toBe('pending'), { timeout: 10_000 })
      return { service, requested, latest, answer: slow.release }
    }

    const MINUTE = 60_000

    it('records a run as started when its terminal opens minutes after the limit', async () => {
      const { service, requested, latest, answer } = await scheduledTerminal('asks, then waits')

      await vi.advanceTimersByTimeAsync(8 * MINUTE)
      expect(latest()?.status).toBe('dispatching')
      answer()
      await vi.advanceTimersByTimeAsync(5_000)

      expect(latest()).toMatchObject({
        status: 'dispatched',
        terminalPaneKey: 'pane-1',
        error: null
      })
      expect(requested).toEqual(['claude'])
      service.stop()
    })

    it('never asks again for a terminal that never answered, since an agent may be in it', async () => {
      const { service, requested, latest } = await scheduledTerminal('asks, then waits')

      await vi.advanceTimersByTimeAsync(15 * MINUTE)

      expect(latest()).toMatchObject({
        status: 'dispatch_failed',
        errorCode: 'terminalDidNotStart',
        errorParams: { seconds: '600' }
      })
      expect(requested).toEqual(['claude'])
      service.stop()
    })

    it('starts the slot again, once, when the limit ran out before any terminal was asked for', async () => {
      const { service, requested, latest, answer } = await scheduledTerminal('waits to ask')

      await vi.advanceTimersByTimeAsync(TERMINAL_AGENT_START_LIMIT_MS + 1_000)
      const failed = latest()
      expect(failed).toMatchObject({
        status: 'dispatch_failed',
        errorCode: 'terminalDidNotStart'
      })
      answer()
      await vi.advanceTimersByTimeAsync(5_000)
      expect(requested).toEqual([])
      await vi.advanceTimersByTimeAsync(5 * MINUTE)

      expect(latest()).toMatchObject({
        status: 'dispatched',
        scheduledFor: failed?.scheduledFor
      })
      expect(requested).toEqual(['claude'])
      service.stop()
    })

    it('starts the slot again when the daemon dropped a create that ran out of time', async () => {
      const { service, requested, latest } = await scheduledTerminal('is canceled')

      await vi.advanceTimersByTimeAsync(5 * MINUTE)

      expect(latest()?.status).toBe('dispatched')
      expect(requested).toEqual(['claude', 'claude'])
      service.stop()
    })
  })
})
