import { expect, it, vi } from 'vitest'
import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'
import { revealWslHiddenAgentProcess } from '../../../providers/foreground/foreground-agent-name'
import { readLaunchedAgentForeground } from './launched-agent-foreground'
import type { LaunchedAgentForeground } from './launched-agent-foreground-verdict'
import {
  createLaunchedAgentWriteGuard,
  createWorkerBriefWriteGuard,
  sendGuardedWorkerBrief,
  type LaunchedAgentWriteGuardRuntime
} from './launched-agent-write-guard'

type WindowsController = Pick<
  RuntimePtyController,
  'getForegroundProcess' | 'inspectProcess' | 'confirmShellForeground'
>

type StubInspection = {
  foregroundProcess: string | null
  verifiedForegroundAgent?: TerminalAgent | null
}

function windowsRuntime(
  controller: WindowsController,
  options: { expectedIncarnationId?: string; shellAloneProvable?: boolean } = {}
): LaunchedAgentWriteGuardRuntime {
  return {
    readLaunchedAgentForeground: (ptyId, agent) =>
      readLaunchedAgentForeground(
        controller,
        { remote: false, windows: true },
        ptyId,
        agent,
        options.expectedIncarnationId
      ),
    subscribeToTerminalData: () => () => {},
    launchedAgentHostProvesAgent: () => false,
    launchedAgentHostProvesShellAlone: () => options.shellAloneProvable === true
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
          ? { verifiedForegroundAgent: 'step' as const }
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
        hasChildProcesses: true
      }
    },
    confirmShellForeground: async () => false
  }
  const runtime: LaunchedAgentWriteGuardRuntime = {
    readLaunchedAgentForeground: (ptyId, agent) =>
      readLaunchedAgentForeground(controller, { remote: false, windows: true }, ptyId, agent),
    subscribeToTerminalData: (_ptyId, callback) => {
      subscriber.emit = callback
      return () => {}
    },
    launchedAgentHostProvesAgent: () => false,
    launchedAgentHostProvesShellAlone: () => true
  }
  const guard = createLaunchedAgentWriteGuard(runtime, 'step', {
    unprovableHost: 'write-if-shell-provable'
  })

  const first = guard.beforeWrite('pty-1')
  inspections[0].resolve({ foregroundProcess: 'step', verifiedForegroundAgent: 'step' })
  await expect(first).resolves.toBeUndefined()

  subscriber.emit('\x1b[?2004')
  const second = guard.beforeWrite('pty-1')
  subscriber.emit('\x1b[?2004')
  inspections[1].resolve({ foregroundProcess: 'step', verifiedForegroundAgent: 'step' })
  await expect(second).rejects.toThrow('agent_not_in_foreground')
})

it('refuses a Step whose owner changed between phases without terminal markers', async () => {
  let stepVerified = true
  const controller: WindowsController = {
    getForegroundProcess: async () => null,
    inspectProcess: async () => ({
      foregroundProcess: 'step',
      ...(stepVerified ? { verifiedForegroundAgent: 'step' as const } : {}),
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
    readLaunchedAgentForeground: async () => verdicts.shift() ?? 'unknown',
    subscribeToTerminalData: () => () => {},
    launchedAgentHostProvesAgent: () => true,
    launchedAgentHostProvesShellAlone: () => false
  }
  const guard = createLaunchedAgentWriteGuard(runtime, 'claude', {
    unprovableHost: 'write-unless-shell'
  })

  await expect(guard.beforeWrite('pty-1')).resolves.toBeUndefined()
  await expect(guard.beforeWrite('pty-1')).resolves.toBeUndefined()
})
