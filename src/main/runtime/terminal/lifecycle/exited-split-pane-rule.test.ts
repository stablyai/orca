import { describe, expect, it } from 'vitest'
import { TerminalRunFactsRegister } from './terminal-run-facts'
import { exitedSplitPaneFacts, exitedSplitPaneOutcome } from './exited-split-pane-rule'
import {
  UNVERIFIED_PROCESS_EXIT_CODE,
  type TerminalExitCause
} from '../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'

describe('exitedSplitPaneOutcome and exitedSplitPaneFacts', () => {
  it('closes interactive non-zero exits after user driving input (e.g. failing command then exit)', () => {
    const runs = new TerminalRunFactsRegister()
    runs.recordSpawnCommit({ id: 'pty-1', incarnationId: 'inc-1' })
    runs.recordInput('pty-1', 'driving', 'false; exit\r')

    const facts = exitedSplitPaneFacts(
      runs,
      { incarnationId: 'inc-1', lastOutputAt: 1_000, connectionId: null },
      'pty-1',
      1,
      { viewShown: true, stopRequested: false }
    )
    expect(facts.freshSpawn).toBe(true)
    expect(facts.clientInputSeen).toBe(true)
    expect(exitedSplitPaneOutcome(facts, true)).toBe('close')
    expect(exitedSplitPaneOutcome(facts, false)).toBe('close')
  })

  it('keeps untouched fresh non-zero exits even when Orca wrote a launch command', () => {
    const runs = new TerminalRunFactsRegister()
    runs.recordSpawnCommit({ id: 'pty-launch', incarnationId: 'inc-2' })
    runs.recordInput('pty-launch', 'launch', 'my-failing-startup-cmd\r')

    const facts = exitedSplitPaneFacts(
      runs,
      { incarnationId: 'inc-2', lastOutputAt: 1_000, connectionId: null },
      'pty-launch',
      1,
      { viewShown: true, stopRequested: false }
    )
    expect(facts.freshSpawn).toBe(true)
    expect(facts.clientInputSeen).toBe(false)
    expect(exitedSplitPaneOutcome(facts, true)).toBe('keep')
    expect(exitedSplitPaneOutcome(facts, false)).toBe('keep')
  })

  it('closes dead reattached non-zero exits, treats SSH as non-local, and keeps unverified negative exits', () => {
    const runs = new TerminalRunFactsRegister()
    runs.recordSpawnCommit({ id: 'pty-reattach', incarnationId: 'inc-3', isReattach: true })

    const reattached = exitedSplitPaneFacts(
      runs,
      { incarnationId: 'inc-3', lastOutputAt: 1_000, connectionId: null },
      'pty-reattach',
      1,
      { viewShown: true, stopRequested: false }
    )
    expect(reattached.freshSpawn).toBe(false)
    expect(exitedSplitPaneOutcome(reattached, true)).toBe('close')

    runs.recordSpawnCommit({ id: 'pty-ssh', incarnationId: 'inc-4' })
    const sshSplitFailure = exitedSplitPaneFacts(
      runs,
      { incarnationId: 'inc-4', lastOutputAt: 1_000, connectionId: 'ssh-conn-1' },
      'pty-ssh',
      1,
      { viewShown: true, stopRequested: false }
    )
    expect(sshSplitFailure.local).toBe(false)
    expect(exitedSplitPaneOutcome(sshSplitFailure, false)).toBe('close')

    const unverified = exitedSplitPaneFacts(
      runs,
      { incarnationId: 'inc-3', lastOutputAt: 1_000, connectionId: null },
      'pty-reattach',
      UNVERIFIED_PROCESS_EXIT_CODE,
      { viewShown: true, stopRequested: false }
    )
    expect(exitedSplitPaneOutcome(unverified, true)).toBe('keep')
  })

  it('keeps a failed worker only Orca drove, and closes it when it finishes or was stopped', () => {
    const outcome = (
      runs: TerminalRunFactsRegister,
      exitCode: number,
      stopRequested = false,
      cause?: TerminalExitCause
    ) => {
      const facts = exitedSplitPaneFacts(
        runs,
        { incarnationId: 'inc-1', lastOutputAt: 1_000, connectionId: null },
        'pty-1',
        exitCode,
        { viewShown: true, stopRequested, cause }
      )
      return [exitedSplitPaneOutcome(facts, false), exitedSplitPaneOutcome(facts, true)]
    }
    const runs = new TerminalRunFactsRegister()
    runs.recordSpawnCommit({ id: 'pty-1', incarnationId: 'inc-1' })
    runs.recordInput('pty-1', 'orchestration', 'dispatched task\r')
    expect(outcome(runs, 1)).toEqual(['keep', 'keep'])
    expect(outcome(runs, 0)).toEqual(['close', 'close'])
    expect(outcome(runs, 129, true)).toEqual(['close', 'close'])
    // A Windows kill from Manage sessions: code 1, no stop request, only the daemon's cause.
    expect(outcome(runs, 1, false, { kind: 'operator_close' })).toEqual(['close', 'close'])
    expect(outcome(runs, 1, false, { kind: 'exited', exitCode: 1 })).toEqual(['keep', 'keep'])

    runs.recordInput('pty-1', 'driving', 'exit\r')
    expect(outcome(runs, 1)).toEqual(['close', 'close'])

    // Typing that lands between the spawn and its commit still counts as the person's.
    const early = new TerminalRunFactsRegister()
    early.recordInput('pty-1', 'orchestration', 'dispatched task\r')
    early.reserveSpawnCommit({ id: 'pty-1', incarnationId: 'inc-1' })
    early.recordInput('pty-1', 'driving', 'exit\r')
    early.recordSpawnCommit({ id: 'pty-1', incarnationId: 'inc-1' })
    expect(outcome(early, 1)).toEqual(['close', 'close'])
  })
})
