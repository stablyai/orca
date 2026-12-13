import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { RuntimeTerminalCreate } from '../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import type * as WorktreeScanCache from '../../../git/worktrees/catalog/worktree-scan-cache'
import type * as WorktreeListing from '../../../git/worktrees/catalog/worktree-listing'
import { settledWriteStub } from '../../../providers/testing/settled-pty-write-stub'
import { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { committingSpawn } from '../../../runtime/terminal/layout/bind-first-pane.test-fixture'
import { AGENT_LAUNCH_METHODS } from '../../../runtime/rpc/methods/agent-launch/agent-launch'
import { DEFAULT_RPC_DISPATCH_CONFIG } from '../../../runtime/rpc/methods/eager-rpc-method-registry'
import type { DispatcherOptions } from '../../../runtime/rpc/dispatcher'
import { makeStore } from '../../../runtime/rpc/server/runtime-rpc-worktree-store-fixtures'
import { pluginRuntimeRpc } from '../../runtime/plugin-runtime-rpc'
import { executePluginHostCall } from './plugin-host-methods'
import { bindPluginHostServices } from './plugin-host-service-bindings'
import { PluginWorkerHostCalls } from '../parent-process/plugin-worker-host-calls'
import { pluginHostCallRevoked } from './plugin-host-call-scope'

vi.mock('../../../git/worktrees/catalog/worktree-scan-cache', async (importOriginal) => {
  const { createWorktreeListingMocks } =
    await import('../../../runtime/rpc/server/runtime-rpc-worktree-store-fixtures')
  return {
    ...(await importOriginal<typeof WorktreeScanCache>()),
    listWorktrees: createWorktreeListingMocks().listWorktrees
  }
})

vi.mock('../../../git/worktrees/catalog/worktree-listing', async (importOriginal) => {
  const { createWorktreeListingMocks } =
    await import('../../../runtime/rpc/server/runtime-rpc-worktree-store-fixtures')
  return {
    ...(await importOriginal<typeof WorktreeListing>()),
    listWorktreesStrict: createWorktreeListingMocks().listWorktreesStrict
  }
})

const PTY_ID = 'plugin-agent-pty'
/** Past the 150 ms polls of the Windows host's wait for the agent to come to the front. */
const COMPOSER_DRAWN_AFTER_MS = 500
const PROMPT = 'Complete the Meego handoff.'
const COMPOSER = readFileSync(
  join(__dirname, '../../../runtime/__fixtures__/zcode-composer-ready.txt'),
  'utf8'
)

/** The ports a workspace create hands the agent it starts; a launch into an existing workspace never reaches them. */
class StartupPortsRuntime extends OrcaRuntimeService {
  startupPorts() {
    return this.localWorktreeTerminalPorts({}, () => {})
  }

  /** The pane a launch just registered runs no WSL distro, as a local spawn's registration states: on a
   *  Windows host, only such a pane can prove its shell alone. */
  declareLocalPane(ptyId: string): void {
    const pty = this.ptysById.get(ptyId)
    if (pty) {
      this.recordPtyWorktree(ptyId, pty.worktreeId, { isWsl: false })
    }
  }
}

/**
 * How a dispatcher gets `agent.launch`. `AGENT_LAUNCH_METHODS` lists it among the methods a
 * dispatcher starts with; `DEFAULT_RPC_DISPATCH_CONFIG` is what `bindPluginRuntime` passes in
 * production, which serves it from a lazy group instead.
 */
type LaunchDispatchConfig = Pick<DispatcherOptions, 'methods' | 'lazyGroups'>

function coldLaunch(
  withPrompt = true,
  dispatch: LaunchDispatchConfig = { methods: AGENT_LAUNCH_METHODS }
) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this fixture supplies the repo/worktree storage used by terminal creation.
  const runtime = new StartupPortsRuntime(makeStore() as never)
  const logs: string[] = []
  let ready = false
  let approved = true
  const writes: { ptyId: string; text: string }[] = []
  const write = (ptyId: string, text: string) => {
    writes.push({ ptyId, text })
    return true
  }
  const foreground = () => (ready ? 'zcode-cli' : 'zsh')
  const drawComposer = () => {
    for (let offset = 0; offset < COMPOSER.length; offset += 4096) {
      runtime.onPtyData(PTY_ID, COMPOSER.slice(offset, offset + 4096), Date.now())
    }
  }
  runtime.setPtyController({
    spawn: committingSpawn(runtime, async () => ({
      id: PTY_ID,
      incarnationId: 'plugin-agent-incarnation'
    })),
    write,
    writeWithSettlement: settledWriteStub(write),
    kill: () => true,
    getForegroundProcess: async () => foreground(),
    // Windows proves no agent by its process name: there a prompt waits until the shell alone is proven,
    // which this pane proves for exactly as long as its shell is in front.
    confirmShellForeground: async () => !ready,
    supportsForegroundObservation: () => true,
    inspectProcess: async () => ({
      foregroundProcess: foreground(),
      hasChildProcesses: ready,
      foregroundObservation: {
        ptyId: PTY_ID,
        ptyIncarnationId: 'plugin-agent-incarnation',
        authorityGeneration: 'plugin-agent-owner',
        observationEpoch: ready ? 2 : 1,
        capturedAgeMs: 0,
        verdict: 'observed',
        source: 'pty-master',
        foregroundKind: ready ? 'non-shell' : 'shell',
        processName: ready ? 'zcode-cli' : 'zsh'
      }
    })
  })
  const assertActive = (signal?: AbortSignal): void => {
    signal?.throwIfAborted()
    if (!approved) {
      throw pluginHostCallRevoked()
    }
  }
  const services = bindPluginHostServices({
    pluginsDataDir: '/unused-plugin-agent-test-data',
    delegate: {
      resolveActiveWorktreeContext: () => runtime.resolveActiveWorktreeContext(),
      listTerminals: (...args) => runtime.listTerminals(...args),
      sendTerminal: (...args) => runtime.sendTerminal(...args),
      dispatchPluginNotification: async () => ({ delivered: true }),
      callRuntime: pluginRuntimeRpc(runtime, dispatch.methods, dispatch.lazyGroups)
    }
  })
  return {
    runtime,
    writes,
    logs,
    launch: async (signal?: AbortSignal) => {
      const receipt = await executePluginHostCall({
        pluginId: 'test.agent-handoff',
        method: 'agent.launch',
        params: {
          workspaceId: 'repo-1::/tmp/worktree-a',
          agent: 'zcode',
          ...(withPrompt ? { prompt: PROMPT } : {})
        },
        surface: 'worker',
        grantedCapabilities: ['agent:launch'],
        services,
        audit: { record: async () => {} },
        scope: {
          signal,
          assertActive: () => assertActive(signal),
          log: (line) => logs.push(line)
        }
      })
      if (receipt.ok) {
        runtime.declareLocalPane(PTY_ID)
      }
      return receipt
    },
    assertActive,
    startupPorts: () => runtime.startupPorts(),
    revokeApproval: () => {
      approved = false
    },
    /** The agent comes to the front now and draws its composer a moment later, as a real one does: a
     *  Windows host waits for the former before it starts watching for the latter. */
    showComposer: () => {
      ready = true
      setTimeout(drawComposer, COMPOSER_DRAWN_AFTER_MS)
    }
  }
}

describe('plugin launch prompt delivery', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  /** A cold launch with a prompt: its call returns once the terminal is published, and the prompt
   *  lands once the composer is up. A call that waited for the whole launch hangs here, since
   *  under fake timers the wait for the composer never ends. */
  async function returnAtPublicationThenSubmit(launch: ReturnType<typeof coldLaunch>) {
    const receipt = await launch.launch()
    if (!receipt.ok) {
      throw new Error(receipt.error)
    }
    const { terminalId } = z.object({ terminalId: z.string() }).parse(receipt.value)
    expect(await launch.runtime.showTerminal(terminalId)).toMatchObject({
      ptyId: PTY_ID,
      worktreeId: 'repo-1::/tmp/worktree-a'
    })
    expect(
      await launch.runtime.isTerminalRunningAgent(terminalId, { retryForegroundWrappers: false })
    ).toBe(false)
    await vi.advanceTimersByTimeAsync(0)
    launch.showComposer()
    await vi.runAllTimersAsync()

    expect(launch.writes, launch.logs.join('\n')).toEqual([
      { ptyId: PTY_ID, text: '\x1b[200~Complete the Meego handoff.\x1b[201~' },
      { ptyId: PTY_ID, text: '\r' }
    ])
  }

  it('submits once to the new terminal after its cold shell becomes an agent composer', async () => {
    vi.useFakeTimers()
    await returnAtPublicationThenSubmit(coldLaunch())
  })

  it('returns at publication through the dispatch config production binds', async () => {
    vi.useFakeTimers()
    await returnAtPublicationThenSubmit(coldLaunch(true, DEFAULT_RPC_DISPATCH_CONFIG))
  })

  it('keeps a deferred prompt out of the terminal when its worker exits after the launch receipt', async () => {
    vi.useFakeTimers()
    const launch = coldLaunch()
    const calls = new PluginWorkerHostCalls()
    const receipt = await launch.launch(calls.start(1))
    if (!receipt.ok) {
      throw new Error(receipt.error)
    }
    const { terminalId } = z.object({ terminalId: z.string() }).parse(receipt.value)
    calls.finish(1)
    expect(
      await launch.runtime.isTerminalRunningAgent(terminalId, { retryForegroundWrappers: false })
    ).toBe(false)
    calls.cancelAll()
    launch.showComposer()
    await vi.runAllTimersAsync()

    expect(launch.writes).toEqual([])
  })

  it('refuses deferred prompt delivery when approval is revoked after the launch receipt', async () => {
    vi.useFakeTimers()
    const launch = coldLaunch()
    const receipt = await launch.launch(new AbortController().signal)
    if (!receipt.ok) {
      throw new Error(receipt.error)
    }
    await vi.advanceTimersByTimeAsync(0)
    launch.revokeApproval()
    launch.showComposer()
    await vi.runAllTimersAsync()

    expect(launch.writes).toEqual([])
  })

  /** An agent a workspace create started, without a prompt of the launch's own. */
  async function startedAgent() {
    const launch = coldLaunch(false)
    const receipt = await launch.launch(new AbortController().signal)
    if (!receipt.ok) {
      throw new Error(receipt.error)
    }
    const { terminalId } = z.object({ terminalId: z.string() }).parse(receipt.value)
    return { launch, terminalId }
  }

  /** The draft and follow-up a create owes its startup agent, each approved again right before it is written. */
  function handOverStartupPrompts(launch: ReturnType<typeof coldLaunch>, terminalId: string): void {
    const ports = launch.startupPorts()
    const guard = { assertBeforePromptWrite: () => launch.assertActive() }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a follow-up's readiness reads only the handle and the PTY its launch spawned.
    const terminal = { handle: terminalId, ptyId: PTY_ID } as RuntimeTerminalCreate
    ports.pasteDraft(terminalId, { agent: 'zcode', content: PROMPT }, undefined, guard)
    ports.sendFollowup(terminalId, { agent: 'zcode', prompt: PROMPT }, terminal, guard)
  }

  it('delivers a startup draft and follow-up to the ready agent while their caller is approved', async () => {
    vi.useFakeTimers()
    const { launch, terminalId } = await startedAgent()
    handOverStartupPrompts(launch, terminalId)
    launch.showComposer()
    await vi.runAllTimersAsync()

    // The draft is pasted once; the follow-up pastes, then submits.
    const pasted = `\x1b[200~${PROMPT}\x1b[201~`
    expect(launch.writes.map((write) => write.text).toSorted()).toEqual(['\r', pasted, pasted])
  })

  it('keeps a startup draft and follow-up from the agent once their caller is revoked while it comes up', async () => {
    vi.useFakeTimers()
    const { launch, terminalId } = await startedAgent()
    handOverStartupPrompts(launch, terminalId)
    launch.revokeApproval()
    launch.showComposer()
    await vi.runAllTimersAsync()

    expect(launch.writes).toEqual([])
  })
})
