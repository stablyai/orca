import { describe, expect, it } from 'vitest'
import {
  HOST_LOST_EXIT_CAUSE,
  type TerminalExitCause
} from '../../../../../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import type { HostProcessInspection } from '../../../../../../../../shared/terminal/pty/lifecycle/terminal-process-inspection'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import { assertExplicitWorkerTerminalUsable } from './explicit-worker-terminal-validation'

const WORKTREE_ID = 'repo::wt'

const OBSERVATION = {
  authorityGeneration: 'g1',
  observationEpoch: 1,
  capturedAgeMs: 0,
  ptyId: 'pty-1',
  ptyIncarnationId: 'inc-1'
}

const POSIX_IDLE_SHELL: HostProcessInspection = {
  foregroundProcess: null,
  hasChildProcesses: false,
  foregroundProcessEvidence: {
    ...OBSERVATION,
    verdict: 'live',
    processName: null,
    fence: {
      platform: 'posix',
      shellPid: 100,
      shellStartTime: 'Mon Dec 1 10:00:00 2026',
      tty: 'ttys001',
      foregroundPgid: 100
    }
  }
}

const WINDOWS_SHELL: HostProcessInspection = {
  foregroundProcess: 'powershell.exe',
  hasChildProcesses: false,
  childProcessEvidence: 'no-children',
  foregroundProcessEvidence: {
    ...OBSERVATION,
    verdict: 'unverifiable',
    reason: 'windows_ssh_foreground_unavailable'
  }
}

function unfencedZsh(reason: string): HostProcessInspection {
  return {
    foregroundProcess: 'zsh',
    hasChildProcesses: false,
    foregroundProcessEvidence: { ...OBSERVATION, verdict: 'unverifiable', reason }
  }
}

function refuse(inspected: HostProcessInspection | null, exitCause?: TerminalExitCause) {
  const stub = {
    showTerminal: async (handle: string) => ({ handle, worktreeId: WORKTREE_ID, exitCause }),
    getTerminalPaneKey: (handle: string) => `tab:${handle}`,
    isTerminalRunningAgent: async () => false,
    inspectTerminalProcess: async () => inspected
  }
  return assertExplicitWorkerTerminalUsable({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the validation reads only these four runtime methods.
    runtime: stub as unknown as OrcaRuntimeService,
    terminal: 'term_worker',
    from: 'term_coord',
    coordinator: null,
    resolvedWorktreeId: WORKTREE_ID
  })
}

describe('assertExplicitWorkerTerminalUsable', () => {
  it.each([
    ['exited', null, { kind: 'exited', exitCode: 1 }],
    ['unrecognized', POSIX_IDLE_SHELL, undefined],
    ['unrecognized', WINDOWS_SHELL, undefined],
    ['unrecognized', { ...unfencedZsh('fence_incomplete'), idleShellProven: true }, undefined],
    ['unverifiable', { ...WINDOWS_SHELL, foregroundProcess: null }, undefined],
    ['unverifiable', unfencedZsh('process_table_unreadable'), undefined],
    ['unverifiable', null, HOST_LOST_EXIT_CAUSE],
    ['unverifiable', null, undefined]
  ] satisfies [string, HostProcessInspection | null, TerminalExitCause | undefined][])(
    'reports %s only when the evidence proves it',
    async (observation, inspected, exitCause) => {
      await expect(refuse(inspected, exitCause)).rejects.toMatchObject({
        code: 'agent_unconfigured',
        data: { observation }
      })
    }
  )
})
