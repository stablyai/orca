import { describe, expect, it } from 'vitest'
import { HOST_LOST_EXIT_CAUSE } from '../../../../../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import {
  clientOnlyUnverifiableInspection,
  type TerminalProcessInspection
} from '../../../../../../../../shared/terminal/pty/lifecycle/terminal-process-inspection'
import type { RuntimeTerminalSummary } from '../../../../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import { assertExplicitWorkerTerminalUsable } from './explicit-worker-terminal-validation'

function makeTerminal(overrides: Partial<RuntimeTerminalSummary> = {}): RuntimeTerminalSummary {
  return {
    handle: 'term_worker',
    ptyId: 'pty-1',
    incarnationId: 'inc-1',
    worktreeId: 'repo::wt-actual',
    worktreePath: '/wt-actual',
    branch: 'main',
    tabId: 'tab-1',
    leafId: 'leaf-1',
    title: 'Shell',
    connected: true,
    writable: true,
    lastOutputAt: null,
    preview: '',
    ...overrides
  }
}

function makeRuntime(
  terminal: RuntimeTerminalSummary,
  inspected: TerminalProcessInspection | null = null
): OrcaRuntimeService {
  const stub = {
    showTerminal: async (handle: string) =>
      handle === 'term_coord'
        ? makeTerminal({ handle: 'term_coord', tabId: 'tab-coord' })
        : terminal,
    getTerminalPaneKey: (handle: string) =>
      handle === 'term_coord' ? 'tab-coord:leaf-coord' : `${terminal.tabId}:${terminal.leafId}`,
    isTerminalRunningAgent: async () => false,
    inspectTerminalProcess: async () => inspected
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: assertExplicitWorkerTerminalUsable reads only these 4 methods on runtime.
  return stub as unknown as OrcaRuntimeService
}

async function catchValidationError(
  terminal: RuntimeTerminalSummary,
  resolvedWorktreeId: string,
  inspected: TerminalProcessInspection | null = null
): Promise<OrchestrationError> {
  try {
    await assertExplicitWorkerTerminalUsable({
      runtime: makeRuntime(terminal, inspected),
      terminal: terminal.handle,
      from: 'term_coord',
      coordinator: null,
      resolvedWorktreeId
    })
  } catch (err) {
    if (err instanceof OrchestrationError) {
      return err
    }
    throw err
  }
  throw new Error('Expected OrchestrationError')
}

describe('assertExplicitWorkerTerminalUsable error details', () => {
  it('names actual and expected worktree IDs on terminal_worktree_mismatch', async () => {
    const err = await catchValidationError(makeTerminal(), 'repo::wt-expected')

    expect(err.code).toBe('terminal_worktree_mismatch')
    expect(err.message).toBe(
      'Terminal term_worker belongs to worktree repo::wt-actual, not repo::wt-expected.'
    )
    expect(err.data).toMatchObject({
      terminal: 'term_worker',
      worktreeId: 'repo::wt-actual',
      expectedWorktreeId: 'repo::wt-expected',
      nextSteps: expect.arrayContaining([
        expect.stringContaining('--worktree id:repo::wt-actual'),
        expect.stringContaining('--worktree id:repo::wt-expected')
      ])
    })
  })

  it('distinguishes exited, unrecognized foreground, no live PTY, and unverifiable states', async () => {
    const exited = await catchValidationError(
      makeTerminal({ exitCause: { kind: 'exited', exitCode: 1 } }),
      'repo::wt-actual'
    )
    expect(exited.code).toBe('agent_unconfigured')
    expect(exited.message).toContain('exited with code 1')
    expect(exited.data).toMatchObject({ observation: 'exited' })

    const shell = await catchValidationError(makeTerminal(), 'repo::wt-actual', {
      foregroundProcess: 'zsh',
      hasChildProcesses: false,
      idleShellProven: true
    })
    expect(shell.message).toContain('idle shell: zsh')
    expect(shell.data).toMatchObject({
      observation: 'unrecognized_foreground',
      foregroundProcess: 'zsh'
    })

    const noPty = await catchValidationError(makeTerminal({ ptyId: null }), 'repo::wt-actual')
    expect(noPty.message).toContain('no live PTY is attached')
    expect(noPty.data).toMatchObject({ observation: 'no_live_pty' })

    const transportLoss = await catchValidationError(
      makeTerminal(),
      'repo::wt-actual',
      clientOnlyUnverifiableInspection('transport_loss')
    )
    expect(transportLoss.message).toContain('could not be verified')
    expect(transportLoss.message).toContain('transport_loss')
    expect(transportLoss.data).toMatchObject({
      observation: 'unverifiable',
      reason: 'transport_loss',
      nextSteps: expect.arrayContaining([
        expect.stringContaining('orca terminal show --terminal term_worker --json')
      ])
    })

    const hostLost = await catchValidationError(
      makeTerminal({ ptyId: null, exitCause: HOST_LOST_EXIT_CAUSE }),
      'repo::wt-actual'
    )
    expect(hostLost.message).toContain('could not be verified')
    expect(hostLost.data).toMatchObject({
      observation: 'unverifiable',
      exitCause: HOST_LOST_EXIT_CAUSE
    })

    const unverifiableHost = await catchValidationError(
      makeTerminal({ ptyId: null }),
      'repo::wt-actual',
      {
        foregroundProcess: null,
        hasChildProcesses: false,
        foregroundProcessEvidence: {
          verdict: 'unverifiable',
          reason: 'ps_unavailable',
          authorityGeneration: 'g1',
          observationEpoch: 1,
          capturedAgeMs: 0,
          ptyId: 'pty-1',
          ptyIncarnationId: 'inc-1'
        }
      }
    )
    expect(unverifiableHost.message).toContain('could not be verified')
    expect(unverifiableHost.data).toMatchObject({
      observation: 'unverifiable',
      reason: 'ps_unavailable'
    })

    const staleNameUnverifiable = await catchValidationError(
      makeTerminal({ ptyId: 'pty-1' }),
      'repo::wt-actual',
      {
        foregroundProcess: 'zsh',
        hasChildProcesses: false,
        foregroundProcessEvidence: {
          verdict: 'unverifiable',
          reason: 'ps_unavailable',
          authorityGeneration: 'g1',
          observationEpoch: 1,
          capturedAgeMs: 0,
          ptyId: 'pty-1',
          ptyIncarnationId: 'inc-1'
        }
      }
    )
    expect(staleNameUnverifiable.message).toContain('could not be verified')
    expect(staleNameUnverifiable.data).toMatchObject({
      observation: 'unverifiable',
      reason: 'ps_unavailable'
    })
  })
})
