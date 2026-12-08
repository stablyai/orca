import type {
  AgentPaneChange,
  AgentTransitionDetector
} from '../../../agent-hooks/observations/agent-transition-detector'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionTurnCompletionSubscriber } from '../../../native-chat/agent-session-wire/observations/structured-agent-session-turn-completion-feed'

export type DeferredSelfSleepCaller =
  | { kind: 'chat'; sessionId: string }
  | { kind: 'terminal'; terminalHandle?: string; paneKey?: string }
  | { kind: 'immediate'; sessionId?: string }

export type DeferredSelfSleepChatHost = {
  readStatusSummary: (sessionId: string) => Pick<AgentSessionStatusSummary, 'status'> | undefined
  subscribeTurnCompletions: (
    subscriber: StructuredAgentSessionTurnCompletionSubscriber
  ) => () => void
}

export type DeferredSelfSleepDeps = {
  getStructuredHost: () => DeferredSelfSleepChatHost | null | undefined
  agentTransitions?: Pick<AgentTransitionDetector, 'subscribe'> &
    Partial<Pick<AgentTransitionDetector, 'phaseOf'>>
  sleepWorktree: (
    worktreeId: string,
    opts: { markChatsAsleep: boolean; force?: boolean; excludeSessionId?: string }
  ) => Promise<unknown>
  chatSettleMs?: number
  terminalSettleMs?: number
  shellGraceMs?: number
  immediateGraceMs?: number
  maxDeferMs?: number
}

const DEFAULT_CHAT_SETTLE_MS = 350
const DEFAULT_TERMINAL_SETTLE_MS = 500
const DEFAULT_SHELL_GRACE_MS = 1_500
const DEFAULT_IMMEDIATE_GRACE_MS = 250
const DEFAULT_MAX_DEFER_MS = 30 * 60 * 1_000

function isChatInTurn(status: AgentSessionStatusSummary['status'] | undefined): boolean {
  return status === 'working' || status === 'attention'
}

function isTerminalInTurn(phase: string | undefined): boolean {
  return phase === 'working' || phase === 'needs-you'
}

/**
 * Coordinates sleeping a workspace requested by an agent running inside that same workspace.
 * Waits until the caller's current turn finishes before stopping its chat/terminals so the final
 * reply reaches the user cleanly.
 */
export class WorkspaceDeferredSelfSleep {
  private readonly pendingByWorktree = new Map<string, () => void>()
  private nextSubSeq = 0

  constructor(private readonly deps: DeferredSelfSleepDeps) {}

  schedule(
    worktreeId: string,
    caller: DeferredSelfSleepCaller,
    opts: { markChatsAsleep: boolean; force?: boolean }
  ): 'after_turn' | 'immediate' {
    this.cancel(worktreeId)
    let active = true
    const cleanups: (() => void)[] = []
    const cleanup = (): void => {
      if (!active) {
        return
      }
      active = false
      if (this.pendingByWorktree.get(worktreeId) === cleanup) {
        this.pendingByWorktree.delete(worktreeId)
      }
      for (const fn of cleanups.splice(0)) {
        try {
          fn()
        } catch {
          // Best-effort teardown of timers/subscriptions.
        }
      }
    }
    this.pendingByWorktree.set(worktreeId, cleanup)

    const addTimer = (ms: number, fn: () => void): void => {
      const handle = setTimeout(fn, ms)
      handle.unref?.()
      cleanups.push(() => clearTimeout(handle))
    }

    const sleepOpts =
      caller.kind === 'immediate' && caller.sessionId
        ? { ...opts, excludeSessionId: caller.sessionId }
        : opts
    const fire = (): void => {
      if (!active) {
        return
      }
      cleanup()
      void this.deps.sleepWorktree(worktreeId, sleepOpts).catch((error: unknown) => {
        console.error('[workspace-sleep] deferred self-sleep failed', { worktreeId, error })
      })
    }

    if (caller.kind === 'immediate') {
      addTimer(this.deps.immediateGraceMs ?? DEFAULT_IMMEDIATE_GRACE_MS, fire)
      return 'immediate'
    }

    if (caller.kind === 'chat') {
      this.scheduleForChat(caller.sessionId, addTimer, cleanups, cleanup, fire)
      return 'after_turn'
    }

    this.scheduleForTerminal(caller.paneKey, addTimer, cleanups, cleanup, fire)
    return 'after_turn'
  }

  cancel(worktreeId: string): void {
    this.pendingByWorktree.get(worktreeId)?.()
  }

  hasPending(worktreeId: string): boolean {
    return this.pendingByWorktree.has(worktreeId)
  }

  private scheduleForChat(
    sessionId: string,
    addTimer: (ms: number, fn: () => void) => void,
    cleanups: (() => void)[],
    cleanup: () => void,
    fire: () => void
  ): void {
    const settleMs = this.deps.chatSettleMs ?? DEFAULT_CHAT_SETTLE_MS
    const host = this.deps.getStructuredHost()
    if (!host || !isChatInTurn(host.readStatusSummary(sessionId)?.status)) {
      if (host) {
        const subId = `workspace-self-sleep-grace:${++this.nextSubSeq}`
        const unsubscribe = host.subscribeTurnCompletions({
          id: subId,
          emit: (event) => {
            if (event.type === 'completion' && event.completion.sessionId === sessionId) {
              cleanup()
            }
          }
        })
        cleanups.push(unsubscribe)
      }
      addTimer(settleMs, () => {
        const currentHost = this.deps.getStructuredHost()
        if (currentHost && isChatInTurn(currentHost.readStatusSummary(sessionId)?.status)) {
          cleanup()
          return
        }
        fire()
      })
      return
    }
    const subId = `workspace-self-sleep:${++this.nextSubSeq}`
    let turnCompleted = false
    const unsubscribe = host.subscribeTurnCompletions({
      id: subId,
      emit: (event) => {
        if (
          turnCompleted ||
          event.type !== 'completion' ||
          event.completion.sessionId !== sessionId
        ) {
          return
        }
        turnCompleted = true
        unsubscribe()
        addTimer(settleMs, () => {
          // If the user already started a new turn before the settle window elapsed, do not interrupt it.
          const currentHost = this.deps.getStructuredHost()
          if (currentHost && isChatInTurn(currentHost.readStatusSummary(sessionId)?.status)) {
            cleanup()
            return
          }
          fire()
        })
      }
    })
    cleanups.push(unsubscribe)
    addTimer(this.deps.maxDeferMs ?? DEFAULT_MAX_DEFER_MS, cleanup)
  }

  private scheduleForTerminal(
    paneKey: string | undefined,
    addTimer: (ms: number, fn: () => void) => void,
    cleanups: (() => void)[],
    cleanup: () => void,
    fire: () => void
  ): void {
    const transitions = this.deps.agentTransitions
    const phaseOf = transitions?.phaseOf?.bind(transitions)
    if (!paneKey || !transitions || !phaseOf || !isTerminalInTurn(phaseOf(paneKey))) {
      if (paneKey && transitions) {
        const unsubscribe = transitions.subscribe((change: AgentPaneChange) => {
          if (change.paneKey !== paneKey) {
            return
          }
          if (
            (change.kind === 'moved' && isTerminalInTurn(change.to)) ||
            (change.kind === 'observed' && isTerminalInTurn(change.phase))
          ) {
            cleanup()
          }
        })
        cleanups.push(unsubscribe)
      }
      addTimer(this.deps.shellGraceMs ?? DEFAULT_SHELL_GRACE_MS, () => {
        if (paneKey && phaseOf && isTerminalInTurn(phaseOf(paneKey))) {
          cleanup()
          return
        }
        fire()
      })
      return
    }
    const settleMs = this.deps.terminalSettleMs ?? DEFAULT_TERMINAL_SETTLE_MS
    let turnCompleted = false
    const unsubscribe = transitions.subscribe((change: AgentPaneChange) => {
      if (turnCompleted || change.paneKey !== paneKey || change.kind !== 'moved') {
        return
      }
      if (change.transition !== 'turn-finished' && change.transition !== 'errored') {
        return
      }
      turnCompleted = true
      unsubscribe()
      addTimer(settleMs, () => {
        if (isTerminalInTurn(phaseOf(paneKey))) {
          cleanup()
          return
        }
        fire()
      })
    })
    cleanups.push(unsubscribe)
    addTimer(this.deps.maxDeferMs ?? DEFAULT_MAX_DEFER_MS, cleanup)
  }
}
