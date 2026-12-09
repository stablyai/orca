import { describe, expect, it, vi } from 'vitest'
import {
  AgentTransitionDetector,
  type AgentPaneChange
} from '../../../agent-hooks/observations/agent-transition-detector'
import type { AgentPhase } from '../../../../shared/agent-status/lifecycle/agent-transitions'
import type { StructuredAgentSessionTurnCompletionSubscriber } from '../../../native-chat/agent-session-wire/observations/structured-agent-session-turn-completion-feed'
import { WorkspaceDeferredSelfSleep } from './workspace-deferred-self-sleep'

describe('WorkspaceDeferredSelfSleep', () => {
  it('waits for the caller chat turn to complete, then sleeps after settle unless a new turn starts', async () => {
    vi.useFakeTimers()
    try {
      let status: 'working' | 'idle' = 'working'
      const subscribers = new Map<string, StructuredAgentSessionTurnCompletionSubscriber>()
      const sleepWorktree = vi.fn(async () => undefined)
      const deferred = new WorkspaceDeferredSelfSleep({
        getStructuredHost: () => ({
          readStatusSummary: () => ({ status }),
          subscribeTurnCompletions: (sub) => {
            subscribers.set(sub.id, sub)
            return () => subscribers.delete(sub.id)
          }
        }),
        sleepWorktree,
        chatSettleMs: 100
      })

      expect(
        deferred.schedule(
          'repo::/wt',
          { kind: 'chat', sessionId: 'sess-1' },
          { markChatsAsleep: true }
        )
      ).toBe('after_turn')
      expect(sleepWorktree).not.toHaveBeenCalled()
      expect(subscribers.size).toBe(1)

      // Unrelated session completion does not trigger sleep.
      for (const sub of subscribers.values()) {
        sub.emit({
          type: 'completion',
          completion: { sessionId: 'other-sess', turnId: 't1', outcome: 'completed' }
        } as never)
      }
      await vi.advanceTimersByTimeAsync(200)
      expect(sleepWorktree).not.toHaveBeenCalled()

      // Caller session completes, then stays idle through the settle window -> sleeps once.
      status = 'idle'
      for (const sub of Array.from(subscribers.values())) {
        sub.emit({
          type: 'completion',
          completion: { sessionId: 'sess-1', turnId: 't2', outcome: 'completed' }
        } as never)
      }
      expect(subscribers.size).toBe(0)
      await vi.advanceTimersByTimeAsync(99)
      expect(sleepWorktree).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(sleepWorktree).toHaveBeenCalledTimes(1)
      expect(sleepWorktree).toHaveBeenCalledWith(
        'repo::/wt',
        expect.objectContaining({ markChatsAsleep: true, admitDeferred: expect.any(Function) })
      )

      // If a new turn starts during the settle window, sleep is aborted.
      status = 'working'
      deferred.schedule(
        'repo::/wt',
        { kind: 'chat', sessionId: 'sess-1' },
        { markChatsAsleep: true }
      )
      status = 'idle'
      for (const sub of Array.from(subscribers.values())) {
        sub.emit({
          type: 'completion',
          completion: { sessionId: 'sess-1', turnId: 't3', outcome: 'completed' }
        } as never)
      }
      status = 'working'
      await vi.advanceTimersByTimeAsync(200)
      expect(sleepWorktree).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('waits for a working terminal pane to finish and cancels cleanly on wake', async () => {
    vi.useFakeTimers()
    try {
      let phase: AgentPhase = 'working'
      const listeners = new Set<(change: AgentPaneChange) => void>()
      const sleepWorktree = vi.fn(async () => undefined)
      const deferred = new WorkspaceDeferredSelfSleep({
        getStructuredHost: () => null,
        agentTransitions: {
          phaseOf: () => phase,
          subscribe: (listener) => {
            listeners.add(listener)
            return () => listeners.delete(listener)
          }
        },
        sleepWorktree,
        terminalSettleMs: 100
      })

      deferred.schedule(
        'repo::/wt',
        { kind: 'terminal', paneKey: 'pane-1' },
        { markChatsAsleep: true }
      )
      expect(listeners.size).toBe(1)

      // Explicit cancel (e.g. wake) removes listener and prevents sleep.
      deferred.cancel('repo::/wt')
      expect(listeners.size).toBe(0)

      // Reschedule: an unproven rest transition (transition: null) must NOT trigger sleep.
      deferred.schedule(
        'repo::/wt',
        { kind: 'terminal', paneKey: 'pane-1' },
        { markChatsAsleep: true }
      )
      phase = 'rest'
      for (const listener of Array.from(listeners)) {
        listener({
          kind: 'moved',
          paneKey: 'pane-1',
          from: 'working',
          to: 'rest',
          transition: null
        } as AgentPaneChange)
      }
      await vi.advanceTimersByTimeAsync(200)
      expect(sleepWorktree).not.toHaveBeenCalled()

      // Actual turn-finished transition sleeps after settle.
      phase = 'done'
      for (const listener of Array.from(listeners)) {
        listener({
          kind: 'moved',
          paneKey: 'pane-1',
          from: 'working',
          to: 'done',
          transition: 'turn-finished'
        } as AgentPaneChange)
      }
      await vi.advanceTimersByTimeAsync(100)
      expect(sleepWorktree).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('cancels grace-period sleep when a new turn starts in a resting terminal or idle chat', async () => {
    vi.useFakeTimers()
    try {
      let phase: AgentPhase = 'rest'
      const listeners = new Set<(change: AgentPaneChange) => void>()
      const sleepWorktree = vi.fn(async () => undefined)
      const deferred = new WorkspaceDeferredSelfSleep({
        getStructuredHost: () => null,
        agentTransitions: {
          phaseOf: () => phase,
          subscribe: (listener) => {
            listeners.add(listener)
            return () => listeners.delete(listener)
          }
        },
        sleepWorktree,
        shellGraceMs: 200
      })

      deferred.schedule(
        'repo::/wt',
        { kind: 'terminal', paneKey: 'pane-1' },
        { markChatsAsleep: true }
      )
      phase = 'working'
      for (const listener of Array.from(listeners)) {
        listener({
          kind: 'moved',
          paneKey: 'pane-1',
          from: 'rest',
          to: 'working',
          transition: 'prompt-submitted'
        } as AgentPaneChange)
      }
      await vi.advanceTimersByTimeAsync(300)
      expect(sleepWorktree).not.toHaveBeenCalled()

      // No new turn during grace -> sleeps normally.
      phase = 'rest'
      deferred.schedule(
        'repo::/wt',
        { kind: 'terminal', paneKey: 'pane-1' },
        { markChatsAsleep: true }
      )
      await vi.advanceTimersByTimeAsync(200)
      expect(sleepWorktree).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('sleeps when a title-only agent finishes after a stale-title rest clear, and preserves immediate caller sessionId', async () => {
    vi.useFakeTimers()
    try {
      const detector = new AgentTransitionDetector({
        resolveTabWorktreeId: () => 'repo::/wt',
        subscribeToPtyExit: () => () => undefined,
        now: () => Date.now()
      })
      const sleepWorktree = vi.fn(async () => undefined)
      const deferred = new WorkspaceDeferredSelfSleep({
        getStructuredHost: () => null,
        agentTransitions: detector,
        sleepWorktree,
        terminalSettleMs: 100,
        immediateGraceMs: 50
      })

      // Seed title pane, then enter working state.
      detector.noteTerminalSideEffects({
        ptyId: 'pty-1',
        paneKey: 'pane-1',
        worktreeId: 'repo::/wt',
        facts: [{ kind: 'title', rawTitle: 'shell' }]
      } as never)
      detector.noteTerminalSideEffects({
        ptyId: 'pty-1',
        paneKey: 'pane-1',
        worktreeId: 'repo::/wt',
        facts: [{ kind: 'title', rawTitle: '✦ Gemini CLI' }]
      } as never)
      expect(detector.phaseOf('pane-1')).toBe('working')

      deferred.schedule(
        'repo::/wt',
        { kind: 'terminal', paneKey: 'pane-1' },
        { markChatsAsleep: true }
      )

      // Stale-title clear moves to rest with transition: null -> must NOT trigger sleep.
      detector.noteTerminalSideEffects({
        ptyId: 'pty-1',
        paneKey: 'pane-1',
        worktreeId: 'repo::/wt',
        facts: [{ kind: 'title', rawTitle: '', staleWorkingTitleClear: true }]
      } as never)
      await vi.advanceTimersByTimeAsync(200)
      expect(sleepWorktree).not.toHaveBeenCalled()

      // Genuine Ready title after stale rest -> emits turn-finished and sleeps after settle.
      detector.noteTerminalSideEffects({
        ptyId: 'pty-1',
        paneKey: 'pane-1',
        worktreeId: 'repo::/wt',
        facts: [{ kind: 'title', rawTitle: '◇ Gemini CLI' }]
      } as never)
      await vi.advanceTimersByTimeAsync(100)
      expect(sleepWorktree).toHaveBeenCalledTimes(1)

      // Immediate self-sleep preserves caller sessionId for admission exclusion.
      deferred.schedule(
        'repo::/wt',
        { kind: 'immediate', sessionId: 'sess-self' },
        { markChatsAsleep: true }
      )
      await vi.advanceTimersByTimeAsync(50)
      expect(sleepWorktree).toHaveBeenLastCalledWith('repo::/wt', {
        markChatsAsleep: true,
        excludeSessionId: 'sess-self'
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps terminal turn admission active while queued sleep waits behind earlier lifecycle work', async () => {
    vi.useFakeTimers()
    try {
      let phase: AgentPhase = 'working'
      const listeners = new Set<(change: AgentPaneChange) => void>()
      let releaseQueuedSleep = (): void => undefined
      let lastAdmitDeferred: (() => string | null) | undefined
      const sleepWorktree = vi.fn(
        async (_worktreeId: string, opts: { admitDeferred?: () => string | null }) => {
          lastAdmitDeferred = opts.admitDeferred
          await new Promise<void>((resolve) => {
            releaseQueuedSleep = resolve
          })
        }
      )
      const deferred = new WorkspaceDeferredSelfSleep({
        getStructuredHost: () => null,
        agentTransitions: {
          phaseOf: () => phase,
          subscribe: (listener) => {
            listeners.add(listener)
            return () => listeners.delete(listener)
          }
        },
        sleepWorktree,
        terminalSettleMs: 50
      })

      deferred.schedule(
        'repo::/wt',
        { kind: 'terminal', paneKey: 'pane-1' },
        { markChatsAsleep: true }
      )
      phase = 'done'
      for (const listener of Array.from(listeners)) {
        listener({
          kind: 'moved',
          paneKey: 'pane-1',
          from: 'working',
          to: 'done',
          transition: 'turn-finished'
        } as AgentPaneChange)
      }
      await vi.advanceTimersByTimeAsync(50)
      expect(sleepWorktree).toHaveBeenCalledTimes(1)
      // Before any new turn, queued admission permits sleeping.
      expect(lastAdmitDeferred?.()).toBeNull()
      expect(listeners.size).toBe(1)

      // User starts a new terminal turn while sleep is still waiting in the lifecycle queue.
      phase = 'working'
      for (const listener of Array.from(listeners)) {
        listener({
          kind: 'moved',
          paneKey: 'pane-1',
          from: 'done',
          to: 'working',
          transition: 'prompt-submitted'
        } as AgentPaneChange)
      }
      // Admission now refuses before terminal teardown, even if the phase later settles again.
      phase = 'rest'
      expect(lastAdmitDeferred?.()).toMatch(/^Cannot sleep workspace repo::\/wt /)
      releaseQueuedSleep?.()
      await Promise.resolve()
      expect(listeners.size).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})
