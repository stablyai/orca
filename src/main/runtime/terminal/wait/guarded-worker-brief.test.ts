import { afterEach, expect, it, vi } from 'vitest'
import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import type { RuntimeTerminalWait } from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'
import { OrcaRuntimeService } from '../../orca-runtime'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { revealWslHiddenAgentProcess } from '../../../providers/foreground/foreground-agent-name'
import { readLaunchedAgentForeground } from './launched-agent-foreground'
import type { LaunchedAgentForeground } from './launched-agent-foreground-verdict'
import {
  createLaunchedAgentWriteGuard,
  createWorkerBriefWriteGuard,
  pinLaunchedAgentWriteOwnership,
  pinVerifiedLaunchedAgentForeground,
  sendGuardedWorkerBrief,
  type LaunchedAgentForegroundPinRuntime,
  type LaunchedAgentWriteGuardRuntime
} from './launched-agent-write-guard'
import {
  deliverStartupFollowupPrompt,
  waitForWorktreeStartupFollowup,
  type WorktreeStartupReadinessHost
} from '../../workspaces/startup/runtime-worktree-startup-readiness'
import { deliverWorkerDispatchPreamble } from '../../rpc/methods/orchestration/worker/start/readiness/deliver-worker-dispatch-preamble'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { waitForWorkerAgentReady } from './launched-agent-composer-readiness'

afterEach(() => {
  vi.useRealTimers()
})

type WindowsController = Pick<
  RuntimePtyController,
  'getForegroundProcess' | 'inspectProcess' | 'confirmShellForeground'
>

type StubInspection = {
  foregroundProcess: string | null
  verifiedForegroundAgent?: TerminalAgent | null
  verifiedForegroundProcessKey?: string
}

function windowsRuntime(
  controller: WindowsController,
  options: { expectedIncarnationId?: string; shellAloneProvable?: boolean } = {}
): LaunchedAgentWriteGuardRuntime {
  return {
    parts: {
      agents: {
        readLaunchedAgentForeground: (ptyId, agent, exact) =>
          readLaunchedAgentForeground(
            controller,
            { remote: false, windows: true },
            ptyId,
            agent,
            options.expectedIncarnationId,
            exact
          ),
        launchedAgentTerminalIdentity: () => undefined,
        launchedAgentHostProvesAgent: () => false,
        launchedAgentHostProvesShellAlone: () => options.shellAloneProvable === true
      },
      output: { subscribeToTerminalData: () => () => {} }
    }
  }
}

it('guards a brief retry past its send, and refuses its Enter once a stop began', async () => {
  const guard = { beforeWrite: async () => undefined, dispose: vi.fn() }
  const retry = Promise.withResolvers<void>()
  let takesBrief = true

  const beforeWrite = await sendGuardedWorkerBrief(
    guard,
    () => takesBrief,
    async (write) => {
      write.onHeldPromptRetry(retry.promise)
      return write.beforeWrite
    }
  )
  expect(guard.dispose).not.toHaveBeenCalled()
  await expect(beforeWrite('pty-1')).resolves.toBeUndefined()
  takesBrief = false
  await expect(beforeWrite('pty-1')).rejects.toThrow('request_aborted')

  retry.resolve()
  await vi.waitFor(() => expect(guard.dispose).toHaveBeenCalledOnce())
})

it('refuses a Windows Step prompt while the owner inspector cannot verify Step', async () => {
  const runtime = windowsRuntime(
    {
      getForegroundProcess: async () => 'step',
      inspectProcess: async () => ({
        foregroundProcess: 'step',
        verifiedForegroundAgent: null,
        hasChildProcesses: true
      }),
      confirmShellForeground: async () => false
    },
    { expectedIncarnationId: 'inc-1', shellAloneProvable: true }
  )

  const briefGuard = createWorkerBriefWriteGuard(runtime, 'step', true)
  if (!briefGuard) {
    throw new Error('expected a Step brief guard')
  }
  await expect(briefGuard.beforeWrite('pty-1')).rejects.toThrow('agent_not_in_foreground')
  const reusedGuard = createWorkerBriefWriteGuard(runtime, 'step', false)
  if (!reusedGuard) {
    throw new Error('expected a non-fresh Step brief guard')
  }
  await expect(reusedGuard.beforeWrite('pty-1')).rejects.toThrow('agent_not_in_foreground')
  const startupGuard = createLaunchedAgentWriteGuard(runtime, 'step', {
    unprovableHost: 'write-if-shell-provable'
  })
  await expect(startupGuard.beforeWrite('pty-1')).rejects.toThrow('agent_not_in_foreground')
})

it('writes a Windows WSL Step prompt after the owner verifies the guest', async () => {
  const runtime = windowsRuntime(
    {
      getForegroundProcess: async () => 'wsl.exe',
      inspectProcess: async (_ptyId, options) => ({
        foregroundProcess: 'step',
        ...(options?.expectedIncarnationId === 'inc-wsl'
          ? { verifiedForegroundAgent: 'step' as const, verifiedForegroundProcessKey: 'step-wsl-a' }
          : {}),
        hasChildProcesses: true
      }),
      confirmShellForeground: async () => false
    },
    { expectedIncarnationId: 'inc-wsl' }
  )
  const guard = createLaunchedAgentWriteGuard(runtime, 'step', {
    unprovableHost: 'write-if-shell-provable'
  })

  await expect(guard.beforeWrite('pty-1')).resolves.toBeUndefined()
})

it('names a WSL-hidden Step only from a positive guest proof', () => {
  expect(revealWslHiddenAgentProcess(null, 'step', true)).toBe('step')
  expect(revealWslHiddenAgentProcess('wsl.exe', 'step', true)).toBe('step')
  expect(revealWslHiddenAgentProcess('bash', 'step', true)).toBe('bash')
  expect(revealWslHiddenAgentProcess(null, null, true)).toBeNull()
  expect(revealWslHiddenAgentProcess('wsl.exe', 'step', false)).toBe('wsl.exe')
})

it('refuses Step on bare remote fallback names while keeping non-Step semantics', async () => {
  const legacy = {
    getForegroundProcess: async () => 'step',
    confirmForegroundProcess: async () => 'step'
  }
  await expect(
    readLaunchedAgentForeground(legacy, { remote: true, windows: false }, 'pty-1', 'step')
  ).resolves.toBe('unknown')
  await expect(
    readLaunchedAgentForeground(legacy, { remote: true, windows: false }, 'pty-1', 'claude')
  ).resolves.toBe('agent')

  const ambiguous = {
    getForegroundProcess: async () => 'node',
    confirmForegroundProcess: async () => 'node',
    inspectProcess: async () => ({
      foregroundProcess: 'node',
      hasChildProcesses: true,
      foregroundProcessEvidence: {
        authorityGeneration: 'gen-1',
        observationEpoch: 1,
        capturedAgeMs: 0,
        ptyId: 'pty-1',
        ptyIncarnationId: 'inc-1',
        verdict: 'unverifiable' as const,
        reason: 'ambiguous_foreground_group'
      }
    })
  }
  await expect(
    readLaunchedAgentForeground(ambiguous, { remote: true, windows: false }, 'pty-1', 'step')
  ).resolves.toBe('unknown')
  await expect(
    readLaunchedAgentForeground(ambiguous, { remote: true, windows: false }, 'pty-1', 'codex')
  ).resolves.toBe('agent')
})

it('preserves unknown permission and shell refusal for non-verified agents on Windows', async () => {
  const unknownRuntime = windowsRuntime({
    getForegroundProcess: async () => null,
    inspectProcess: async () => ({ foregroundProcess: 'claude', hasChildProcesses: true }),
    confirmShellForeground: async () => false
  })
  const allowed = createLaunchedAgentWriteGuard(unknownRuntime, 'claude', {
    unprovableHost: 'write-unless-shell'
  })
  await expect(allowed.beforeWrite('pty-1')).resolves.toBeUndefined()

  const shellRuntime = windowsRuntime({
    getForegroundProcess: async () => null,
    inspectProcess: async () => ({ foregroundProcess: 'claude', hasChildProcesses: true }),
    confirmShellForeground: async () => true
  })
  const refused = createLaunchedAgentWriteGuard(shellRuntime, 'claude', {
    unprovableHost: 'write-unless-shell'
  })
  await expect(refused.beforeWrite('pty-1')).rejects.toThrow('agent_not_in_foreground')
})

it('refuses a proven Step whose shell returns during re-inspection', async () => {
  const inspections = [
    Promise.withResolvers<StubInspection>(),
    Promise.withResolvers<StubInspection>()
  ]
  let index = 0
  const subscriber = { emit: (_data: string): void => {} }
  const controller: WindowsController = {
    getForegroundProcess: async () => null,
    inspectProcess: async () => {
      const inspection = await inspections[index++].promise
      return {
        foregroundProcess: inspection.foregroundProcess,
        ...(inspection.verifiedForegroundAgent !== undefined
          ? { verifiedForegroundAgent: inspection.verifiedForegroundAgent }
          : {}),
        ...(inspection.verifiedForegroundProcessKey !== undefined
          ? { verifiedForegroundProcessKey: inspection.verifiedForegroundProcessKey }
          : {}),
        hasChildProcesses: true
      }
    },
    confirmShellForeground: async () => false
  }
  const runtime: LaunchedAgentWriteGuardRuntime = {
    parts: {
      agents: {
        readLaunchedAgentForeground: (ptyId, agent, exact) =>
          readLaunchedAgentForeground(
            controller,
            { remote: false, windows: true },
            ptyId,
            agent,
            undefined,
            exact
          ),
        launchedAgentTerminalIdentity: () => undefined,
        launchedAgentHostProvesAgent: () => false,
        launchedAgentHostProvesShellAlone: () => true
      },
      output: {
        subscribeToTerminalData: (_ptyId, callback) => {
          subscriber.emit = callback
          return () => {}
        }
      }
    }
  }
  const guard = createLaunchedAgentWriteGuard(runtime, 'step', {
    unprovableHost: 'write-if-shell-provable'
  })

  const first = guard.beforeWrite('pty-1')
  inspections[0].resolve({
    foregroundProcess: 'step',
    verifiedForegroundAgent: 'step',
    verifiedForegroundProcessKey: 'step-a'
  })
  await expect(first).resolves.toBeUndefined()

  subscriber.emit('\x1b[?2004')
  const second = guard.beforeWrite('pty-1')
  subscriber.emit('\x1b[?2004')
  inspections[1].resolve({
    foregroundProcess: 'step',
    verifiedForegroundAgent: 'step',
    verifiedForegroundProcessKey: 'step-a'
  })
  await expect(second).rejects.toThrow('agent_not_in_foreground')
})

it('refuses a Step whose owner changed between phases without terminal markers', async () => {
  let stepVerified = true
  const controller: WindowsController = {
    getForegroundProcess: async () => null,
    inspectProcess: async () => ({
      foregroundProcess: 'step',
      ...(stepVerified
        ? { verifiedForegroundAgent: 'step' as const, verifiedForegroundProcessKey: 'step-a' }
        : {}),
      hasChildProcesses: true
    }),
    confirmShellForeground: async () => !stepVerified
  }
  const runtime = windowsRuntime(controller)
  const guard = createLaunchedAgentWriteGuard(runtime, 'step', {
    unprovableHost: 'write-if-shell-provable'
  })

  await expect(guard.beforeWrite('pty-1')).resolves.toBeUndefined()
  stepVerified = false
  await expect(guard.beforeWrite('pty-1')).rejects.toThrow('agent_not_in_foreground')
})

it('reuses a proven non-verified agent between phases', async () => {
  const verdicts: LaunchedAgentForeground[] = ['agent', 'shell']
  const runtime: LaunchedAgentWriteGuardRuntime = {
    parts: {
      agents: {
        readLaunchedAgentForeground: async () => verdicts.shift() ?? 'unknown',
        launchedAgentTerminalIdentity: () => undefined,
        launchedAgentHostProvesAgent: () => true,
        launchedAgentHostProvesShellAlone: () => false
      },
      output: { subscribeToTerminalData: () => () => {} }
    }
  }
  const guard = createLaunchedAgentWriteGuard(runtime, 'claude', {
    unprovableHost: 'write-unless-shell'
  })

  await expect(guard.beforeWrite('pty-1')).resolves.toBeUndefined()
  await expect(guard.beforeWrite('pty-1')).resolves.toBeUndefined()
})

function stepGuardRuntime(options: { readKey: () => string | undefined }): {
  runtime: LaunchedAgentForegroundPinRuntime
  exactReads: () => number
} {
  const identity = { incarnationId: 'inc-1' }
  let exactReads = 0
  const runtime: LaunchedAgentForegroundPinRuntime = {
    parts: {
      agents: {
        readLaunchedAgentForeground: async (_ptyId, _agent, exact) => {
          if (!exact) {
            throw new Error('expected an exact read')
          }
          exactReads += 1
          const key = options.readKey()
          exact.named = key !== undefined
          if (key !== undefined) {
            exact.foregroundProcessKey = key
          }
          return 'agent'
        },
        launchedAgentTerminalIdentity: () => identity,
        launchedAgentHostProvesAgent: () => false,
        launchedAgentHostProvesShellAlone: () => true
      },
      output: { subscribeToTerminalData: () => () => {} },
      records: { getTerminalPtyIdForHandle: () => 'pty-1' }
    }
  }
  return { runtime, exactReads: () => exactReads }
}

it('keeps verified Step ownership for the same host process key across writes', async () => {
  const { runtime, exactReads } = stepGuardRuntime({ readKey: () => 'step-a' })
  const guard = createLaunchedAgentWriteGuard(runtime, 'step', {
    unprovableHost: 'write-if-shell-provable'
  })

  await expect(guard.beforeWrite('pty-1')).resolves.toBeUndefined()
  await expect(guard.beforeWrite('pty-1')).resolves.toBeUndefined()
  expect(exactReads()).toBe(2)
})

it('refuses a delayed Enter or retry once another verified Step replaces the pinned process', async () => {
  let key = 'step-a'
  const { runtime } = stepGuardRuntime({ readKey: () => key })
  const guard = createLaunchedAgentWriteGuard(runtime, 'step', {
    unprovableHost: 'write-if-shell-provable'
  })
  await expect(guard.beforeWrite('pty-1')).resolves.toBeUndefined()

  key = 'step-b'
  await expect(guard.beforeWrite('pty-1')).rejects.toThrow('agent_not_in_foreground')
  await expect(guard.beforeWrite('pty-1')).rejects.toThrow('agent_not_in_foreground')
})

it('refuses a verified Step missing its host process key', async () => {
  const { runtime } = stepGuardRuntime({ readKey: () => undefined })
  const guard = createLaunchedAgentWriteGuard(runtime, 'step', {
    unprovableHost: 'write-if-shell-provable'
  })

  await expect(guard.beforeWrite('pty-1')).rejects.toThrow('agent_not_in_foreground')
})

it('keeps seeded Step ownership across replacement and refuses another verified process', async () => {
  let key = 'step-a'
  const { runtime } = stepGuardRuntime({ readKey: () => key })
  const ownership = pinLaunchedAgentWriteOwnership(runtime, 'pty-1', key)
  if (!ownership) {
    throw new Error('expected seeded ownership')
  }
  key = 'step-b'
  const guard = createLaunchedAgentWriteGuard(runtime, 'step', {
    unprovableHost: 'write-if-shell-provable',
    initialOwnership: ownership
  })

  await expect(guard.beforeWrite('pty-1')).rejects.toThrow('agent_not_in_foreground')
  await expect(guard.beforeWrite('pty-2')).rejects.toThrow('agent_not_in_foreground')
})

it('forwards the verified process key from observed local and remote owner evidence', async () => {
  const observed = {
    supportsForegroundObservation: () => true,
    getForegroundProcess: async () => null,
    inspectProcess: async () => ({
      foregroundProcess: 'step',
      verifiedForegroundAgent: 'step' as const,
      verifiedForegroundProcessKey: 'step-live',
      hasChildProcesses: true,
      foregroundObservation: {
        ptyId: 'pty-1',
        ptyIncarnationId: 'inc-1',
        authorityGeneration: 'gen-1',
        observationEpoch: 1,
        capturedAgeMs: 0,
        verdict: 'observed' as const,
        source: 'pty-master' as const,
        foregroundKind: 'non-shell' as const,
        processName: 'step',
        verifiedForegroundAgent: 'step' as const,
        verifiedForegroundProcessKey: 'step-live'
      }
    })
  }
  const localExact: { named: boolean; foregroundProcessKey?: string } = { named: false }
  await expect(
    readLaunchedAgentForeground(
      observed,
      { remote: false, windows: false },
      'pty-1',
      'step',
      'inc-1',
      localExact
    )
  ).resolves.toBe('agent')
  expect(localExact).toMatchObject({ named: true, foregroundProcessKey: 'step-live' })

  const remote = {
    getForegroundProcess: async () => null,
    inspectProcess: async () => ({
      foregroundProcess: 'step',
      verifiedForegroundAgent: 'step' as const,
      verifiedForegroundProcessKey: 'step-remote',
      hasChildProcesses: true,
      foregroundProcessEvidence: {
        authorityGeneration: 'gen-1',
        observationEpoch: 1,
        capturedAgeMs: 0,
        ptyId: 'pty-1',
        ptyIncarnationId: 'inc-1',
        verdict: 'live' as const,
        processName: 'step',
        fence: {
          platform: 'posix' as const,
          shellPid: 10,
          shellStartTime: '100',
          tty: '/dev/pts/0',
          foregroundPgid: 11,
          process: { pid: 12, startTime: '200' }
        }
      }
    })
  }
  const remoteExact: { named: boolean; foregroundProcessKey?: string } = { named: false }
  await expect(
    readLaunchedAgentForeground(
      remote,
      { remote: true, windows: false },
      'pty-1',
      'step',
      undefined,
      remoteExact
    )
  ).resolves.toBe('agent')
  expect(remoteExact).toMatchObject({ named: true, foregroundProcessKey: 'step-remote' })
})

it('writes nothing when a replacement Step takes the PTY after readiness pinned its process', async () => {
  let key: string | undefined = 'step-a'
  const { runtime } = stepGuardRuntime({ readKey: () => key })
  const ownership = await pinVerifiedLaunchedAgentForeground(runtime, 'term-1', 'step')
  expect(ownership).toMatchObject({ ptyId: 'pty-1', processKey: 'step-a' })

  key = 'step-b'
  const written: string[] = []
  await expect(
    sendGuardedWorkerBrief(
      createWorkerBriefWriteGuard(runtime, 'step', true, ownership ?? undefined),
      () => true,
      async (write) => {
        await write.beforeWrite('pty-1')
        written.push('brief')
        return 'sent'
      }
    )
  ).rejects.toThrow('agent_not_in_foreground')
  expect(written).toEqual([])
})

it('delivers a fresh Step brief while the readiness-pinned process stays in front', async () => {
  const { runtime } = stepGuardRuntime({ readKey: () => 'step-a' })
  const ownership = await pinVerifiedLaunchedAgentForeground(runtime, 'term-1', 'step')
  const guard = createWorkerBriefWriteGuard(runtime, 'step', true, ownership ?? undefined)
  const written: string[] = []
  await expect(
    sendGuardedWorkerBrief(
      guard,
      () => true,
      async (write) => {
        await write.beforeWrite('pty-1')
        written.push('brief')
        return 'sent'
      }
    )
  ).resolves.toBe('sent')
  expect(written).toEqual(['brief'])
})

it('refuses to pin a verified Step when the host supplies no process key', async () => {
  const { runtime } = stepGuardRuntime({ readKey: () => undefined })
  await expect(pinVerifiedLaunchedAgentForeground(runtime, 'term-1', 'step')).resolves.toBeNull()
})

it.each([
  { launchedAgent: 'step', wokenAgent: null },
  { launchedAgent: null, wokenAgent: 'step' }
])(
  'refuses a started Step brief without its readiness pin ($launchedAgent/$wokenAgent)',
  async ({ launchedAgent, wokenAgent }) => {
    const db = new OrchestrationDb(':memory:')
    try {
      await expect(
        deliverWorkerDispatchPreamble({
          runtime: new OrcaRuntimeService(partialRuntimeStore()),
          db,
          structuredSession: null,
          terminalHandle: 'term-1',
          dispatchId: 'dispatch-1',
          dispatchDepth: 0,
          runId: 'run-1',
          taskId: 'task-1',
          taskSpec: 'do the work',
          coordinatorHandle: 'term-coordinator',
          devMode: false,
          requestId: 'request-1',
          agent: 'step',
          launchedAgent,
          wokenAgent
        })
      ).rejects.toThrow('agent_not_in_foreground')
    } finally {
      db.close()
    }
  }
)

function stepFollowupFixture(options: {
  foregroundKey: () => string | undefined
  onBeforeSend?: () => void
}) {
  const runtime = new OrcaRuntimeService(partialRuntimeStore())
  const wait: RuntimeTerminalWait = {
    handle: 'term-1',
    condition: 'tui-idle',
    satisfied: true,
    status: 'running',
    exitCode: null
  }
  vi.spyOn(runtime.parts.startupPrompts, 'waitForFreshWorkerComposer').mockResolvedValue(wait)
  vi.spyOn(runtime.parts.output, 'subscribeToTerminalData').mockReturnValue(() => {})
  vi.spyOn(runtime.parts.agents, 'launchedAgentTerminalIdentity').mockReturnValue({
    incarnationId: 'inc-1'
  })
  vi.spyOn(runtime.parts.agents, 'readLaunchedAgentForeground').mockImplementation(
    async (_ptyId, _agent, exact) => {
      const key = options.foregroundKey()
      if (exact) {
        exact.named = key !== undefined
        if (key !== undefined) {
          exact.foregroundProcessKey = key
        }
      }
      return 'agent'
    }
  )
  const written: { handle: string; prompt: string; bytesWritten: number }[] = []
  vi.spyOn(runtime.parts.input, 'sendTerminalAgentPrompt').mockImplementation(
    async (handle, prompt, sendOptions) => {
      options.onBeforeSend?.()
      await sendOptions.beforeWrite?.('pty-1')
      const bytesWritten = Buffer.byteLength(prompt)
      written.push({ handle, prompt, bytesWritten })
      return { handle, accepted: true, bytesWritten }
    }
  )
  const host: WorktreeStartupReadinessHost = {
    getPtyId: () => 'pty-1',
    getForegroundProcess: async () => 'step',
    inspectProcess: async () => ({
      foregroundProcess: 'step',
      verifiedForegroundAgent: 'step',
      verifiedForegroundProcessKey: options.foregroundKey()
    }),
    subscribeToData: () => () => {},
    readRecentOutput: () => undefined,
    write: () => {}
  }
  return { runtime, host, written }
}

it('pins Step ownership at worktree readiness and refuses a replacement before the first write', async () => {
  let key = 'step-a'
  const fixture = stepFollowupFixture({
    foregroundKey: () => key,
    onBeforeSend: () => {
      key = 'step-b'
    }
  })
  const delivered = await deliverStartupFollowupPrompt(fixture.runtime, fixture.host, 'term-1', {
    agent: 'step',
    prompt: 'run this'
  })
  expect(delivered).toBe(false)
  expect(fixture.written).toEqual([])
})

it('delivers a Step followup when the pinned process stays the same through the first write', async () => {
  const fixture = stepFollowupFixture({ foregroundKey: () => 'step-a' })
  const delivered = await deliverStartupFollowupPrompt(fixture.runtime, fixture.host, 'term-1', {
    agent: 'step',
    prompt: 'run this'
  })
  expect(delivered).toBe(true)
  expect(fixture.written).toEqual([{ handle: 'term-1', prompt: 'run this', bytesWritten: 8 }])
})

it('gives a slow verified Step the normal readiness budget and sends once on the original PTY', async () => {
  vi.useFakeTimers()
  const startedAt = Date.now()
  const fixture = stepFollowupFixture({ foregroundKey: () => 'step-a' })
  const inspect = fixture.host.inspectProcess
  if (!inspect) {
    throw new Error('expected inspectProcess')
  }
  fixture.host.inspectProcess = async (ptyId) =>
    Date.now() - startedAt >= 4_500
      ? inspect(ptyId)
      : { foregroundProcess: 'step', verifiedForegroundAgent: null }

  const delivered = deliverStartupFollowupPrompt(fixture.runtime, fixture.host, 'term-1', {
    agent: 'step',
    prompt: 'run this'
  })
  await vi.advanceTimersByTimeAsync(4_500)

  await expect(delivered).resolves.toBe(true)
  expect(fixture.written).toEqual([{ handle: 'term-1', prompt: 'run this', bytesWritten: 8 }])
})

it('does not deliver a Step prompt when its composer readiness arrives after the shared deadline', async () => {
  vi.useFakeTimers()
  const startedAt = Date.now()
  const fixture = stepFollowupFixture({ foregroundKey: () => 'step-a' })
  const inspect = fixture.host.inspectProcess
  if (!inspect) {
    throw new Error('expected inspectProcess')
  }
  fixture.host.inspectProcess = async (ptyId) =>
    Date.now() - startedAt >= 4_500
      ? inspect(ptyId)
      : { foregroundProcess: 'step', verifiedForegroundAgent: null }
  const composer = Promise.withResolvers<RuntimeTerminalWait>()
  vi.spyOn(fixture.runtime.parts.startupPrompts, 'waitForFreshWorkerComposer').mockReturnValue(
    composer.promise
  )

  const delivered = deliverStartupFollowupPrompt(fixture.runtime, fixture.host, 'term-1', {
    agent: 'step',
    prompt: 'run this'
  })
  await vi.advanceTimersByTimeAsync(61_000)

  // The foreground proof lands at 4.5s; this readiness lands after the 60s deadline.
  composer.resolve({
    handle: 'term-1',
    condition: 'tui-idle',
    satisfied: true,
    status: 'running',
    exitCode: null
  })

  await expect(delivered).resolves.toBe(false)
  expect(fixture.written).toEqual([])
})

it('refuses a slow verified Step proof that arrives after the shared readiness deadline', async () => {
  vi.useFakeTimers()
  const fixture = stepFollowupFixture({ foregroundKey: () => 'step-a' })
  const inspect = fixture.host.inspectProcess
  if (!inspect) {
    throw new Error('expected inspectProcess')
  }
  const inspection = Promise.withResolvers<Awaited<ReturnType<typeof inspect>>>()
  fixture.host.inspectProcess = () => inspection.promise

  const delivered = deliverStartupFollowupPrompt(fixture.runtime, fixture.host, 'term-1', {
    agent: 'step',
    prompt: 'run this'
  })
  await vi.advanceTimersByTimeAsync(60_000)

  await expect(delivered).resolves.toBe(false)
  expect(fixture.written).toEqual([])

  inspection.resolve(await inspect('pty-1'))
  await vi.advanceTimersByTimeAsync(0)
  expect(fixture.written).toEqual([])
})

it.each([
  { label: 'fresh', reusesTerminal: false },
  { label: 'woken', reusesTerminal: true }
])(
  'pins a $label Step during readiness and refuses a later replacement before the first write',
  async ({ reusesTerminal }) => {
    let key = 'step-a'
    const fixture = stepFollowupFixture({ foregroundKey: () => key })
    vi.spyOn(fixture.runtime.parts.records, 'getTerminalPtyIdForHandle').mockReturnValue('pty-1')
    vi.spyOn(fixture.runtime.parts.input, 'waitForTerminal').mockResolvedValue({
      handle: 'term-1',
      condition: 'tui-idle',
      satisfied: true,
      status: 'running',
      exitCode: null
    })
    if (reusesTerminal) {
      vi.spyOn(fixture.runtime.parts.resume, 'wakeSleptAgentHandle').mockReturnValue(
        Promise.resolve('term-1')
      )
    }
    let ownership: Awaited<ReturnType<typeof pinVerifiedLaunchedAgentForeground>> = null
    await waitForWorkerAgentReady(fixture.runtime, 'term-1', {
      agent: 'step',
      reusesTerminal,
      timeoutMs: 60_000,
      onStartedAgentReady: async () => {
        ownership = await pinVerifiedLaunchedAgentForeground(fixture.runtime, 'term-1', 'step')
        if (!ownership) {
          throw new Error('expected readiness pin')
        }
      }
    })
    if (!ownership) {
      throw new Error('expected readiness pin')
    }
    key = 'step-b'
    const written: string[] = []
    await expect(
      sendGuardedWorkerBrief(
        createWorkerBriefWriteGuard(fixture.runtime, 'step', true, ownership),
        () => true,
        async (write) => {
          await write.beforeWrite('pty-1')
          written.push('brief')
          return 'sent'
        }
      )
    ).rejects.toThrow('agent_not_in_foreground')
    expect(written).toEqual([])
  }
)

it('keeps a verified Step without a process key from passing worktree readiness', async () => {
  vi.useFakeTimers()
  const fixture = stepFollowupFixture({ foregroundKey: () => undefined })
  const waiting = waitForWorktreeStartupFollowup(
    fixture.host,
    'term-1',
    'step',
    undefined,
    undefined,
    { deadline: Date.now() + 300 }
  )
  await vi.advanceTimersByTimeAsync(300)

  await expect(waiting).resolves.toBeNull()
})
