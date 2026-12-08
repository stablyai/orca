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
    opts: {
      markChatsAsleep: boolean
      force?: boolean
      excludeSessionId?: string
      admitDeferred?: () => string | null
    }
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

const isChatInTurn = (status: AgentSessionStatusSummary['status'] | undefined): boolean =>
  status === 'working' || status === 'attention'

const isTerminalInTurn = (phase: string | undefined): boolean =>
  phase === 'working' || phase === 'needs-you'

const isTerminalNewTurn = (change: AgentPaneChange): boolean =>
  (change.kind === 'moved' && isTerminalInTurn(change.to)) ||
  (change.kind === 'observed' && isTerminalInTurn(change.phase))

/**
 * Coordinates sleeping a workspace requested by an agent running inside that same workspace.
 * Waits until the caller's current turn finishes and keeps caller-turn admission active while
 * the sleep waits in the workspace lifecycle queue.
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
    let fired = false
    let invalidatedReason: string | null = null
    const timerCleanups: (() => void)[] = []
    const watcherCleanups: (() => void)[] = []
    const refusal = (detail: string): string => `Cannot sleep workspace ${worktreeId} ${detail}.`
    const runCleanups = (list: (() => void)[]): void => {
      for (const fn of list.splice(0)) {
        try {
          fn()
        } catch {
          // Best-effort teardown of timers/subscriptions.
        }
      }
    }
    const cleanup = (): void => {
      if (!active) {
        return
      }
      active = false
      if (this.pendingByWorktree.get(worktreeId) === invalidate) {
        this.pendingByWorktree.delete(worktreeId)
      }
      runCleanups(timerCleanups)
      runCleanups(watcherCleanups)
    }
    const invalidate = (
      reason = refusal('because the deferred self-sleep was cancelled')
    ): void => {
      invalidatedReason ??= reason
      cleanup()
    }
    this.pendingByWorktree.set(worktreeId, invalidate)

    const addTimer = (ms: number, fn: () => void): void => {
      const handle = setTimeout(fn, ms)
      handle.unref?.()
      timerCleanups.push(() => clearTimeout(handle))
    }
    const addWatcher = (fn: () => void): void => {
      watcherCleanups.push(fn)
    }

    const admitDeferred = (): string | null => {
      if (invalidatedReason) {
        return invalidatedReason
      }
      if (caller.kind === 'chat') {
        const host = this.deps.getStructuredHost()
        return host && isChatInTurn(host.readStatusSummary(caller.sessionId)?.status)
          ? refusal(`while caller chat ${caller.sessionId} is in an active turn`)
          : null
      }
      if (caller.kind === 'terminal' && caller.paneKey) {
        const phaseOf = this.deps.agentTransitions?.phaseOf?.bind(this.deps.agentTransitions)
        return phaseOf && isTerminalInTurn(phaseOf(caller.paneKey))
          ? refusal(`while caller terminal ${caller.paneKey} is in an active turn`)
          : null
      }
      return null
    }

    const sleepOpts =
      caller.kind === 'immediate' && caller.sessionId
        ? { ...opts, excludeSessionId: caller.sessionId }
        : opts
    const fire = (): void => {
      if (!active || fired || invalidatedReason) {
        return
      }
      fired = true
      runCleanups(timerCleanups)
      if (caller.kind === 'immediate') {
        cleanup()
        void this.deps.sleepWorktree(worktreeId, sleepOpts).catch((error: unknown) => {
          console.error('[workspace-sleep] deferred self-sleep failed', { worktreeId, error })
        })
        return
      }
      if (caller.kind === 'chat') {
        this.watchChatNewTurn(
          this.deps.getStructuredHost(),
          caller.sessionId,
          'queued',
          addWatcher,
          () => invalidate(refusal(`because caller chat ${caller.sessionId} started a new turn`))
        )
      }
      void this.deps
        .sleepWorktree(worktreeId, { ...sleepOpts, admitDeferred })
        .catch((error: unknown) => {
          if ((error as { code?: unknown } | null)?.code !== 'workspace_busy') {
            console.error('[workspace-sleep] deferred self-sleep failed', { worktreeId, error })
          }
        })
        .finally(cleanup)
    }

    if (caller.kind === 'immediate') {
      addTimer(this.deps.immediateGraceMs ?? DEFAULT_IMMEDIATE_GRACE_MS, fire)
      return 'immediate'
    }
    if (caller.kind === 'chat') {
      this.scheduleForChat(caller.sessionId, addTimer, addWatcher, invalidate, refusal, fire)
      return 'after_turn'
    }
    this.scheduleForTerminal(caller.paneKey, addTimer, addWatcher, invalidate, refusal, fire)
    return 'after_turn'
  }

  cancel(worktreeId: string): void {
    this.pendingByWorktree.get(worktreeId)?.()
  }

  hasPending(worktreeId: string): boolean {
    return this.pendingByWorktree.has(worktreeId)
  }

  private watchChatNewTurn(
    host: DeferredSelfSleepChatHost | null | undefined,
    sessionId: string,
    tag: string,
    addWatcher: (fn: () => void) => void,
    onNewTurn: () => void
  ): void {
    if (!host) {
      return
    }
    addWatcher(
      host.subscribeTurnCompletions({
        id: `workspace-self-sleep-${tag}:${++this.nextSubSeq}`,
        emit: (event) => {
          if (event.type === 'completion' && event.completion.sessionId === sessionId) {
            onNewTurn()
          }
        }
      })
    )
  }

  private scheduleForChat(
    sessionId: string,
    addTimer: (ms: number, fn: () => void) => void,
    addWatcher: (fn: () => void) => void,
    invalidate: (reason?: string) => void,
    refusal: (detail: string) => string,
    fire: () => void
  ): void {
    const settleMs = this.deps.chatSettleMs ?? DEFAULT_CHAT_SETTLE_MS
    const fireAfterSettle = (): void => {
      addTimer(settleMs, () => {
        const host = this.deps.getStructuredHost()
        if (host && isChatInTurn(host.readStatusSummary(sessionId)?.status)) {
          invalidate(refusal(`while caller chat ${sessionId} is in an active turn`))
          return
        }
        fire()
      })
    }
    const host = this.deps.getStructuredHost()
    if (!host || !isChatInTurn(host.readStatusSummary(sessionId)?.status)) {
      this.watchChatNewTurn(host, sessionId, 'grace', addWatcher, () =>
        invalidate(refusal(`because caller chat ${sessionId} started a new turn`))
      )
      fireAfterSettle()
      return
    }
    let turnCompleted = false
    const unsubscribe = host.subscribeTurnCompletions({
      id: `workspace-self-sleep:${++this.nextSubSeq}`,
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
        fireAfterSettle()
      }
    })
    addWatcher(unsubscribe)
    addTimer(this.deps.maxDeferMs ?? DEFAULT_MAX_DEFER_MS, () => invalidate())
  }

  private scheduleForTerminal(
    paneKey: string | undefined,
    addTimer: (ms: number, fn: () => void) => void,
    addWatcher: (fn: () => void) => void,
    invalidate: (reason?: string) => void,
    refusal: (detail: string) => string,
    fire: () => void
  ): void {
    const transitions = this.deps.agentTransitions
    const phaseOf = transitions?.phaseOf?.bind(transitions)
    if (!paneKey || !transitions || !phaseOf || !isTerminalInTurn(phaseOf(paneKey))) {
      if (paneKey && transitions) {
        addWatcher(
          transitions.subscribe((change: AgentPaneChange) => {
            if (change.paneKey === paneKey && isTerminalNewTurn(change)) {
              invalidate(refusal(`because caller terminal ${paneKey} started a new turn`))
            }
          })
        )
      }
      addTimer(this.deps.shellGraceMs ?? DEFAULT_SHELL_GRACE_MS, () => {
        if (paneKey && phaseOf && isTerminalInTurn(phaseOf(paneKey))) {
          invalidate(refusal(`while caller terminal ${paneKey} is in an active turn`))
          return
        }
        fire()
      })
      return
    }
    const settleMs = this.deps.terminalSettleMs ?? DEFAULT_TERMINAL_SETTLE_MS
    let turnCompleted = false
    addWatcher(
      transitions.subscribe((change: AgentPaneChange) => {
        if (change.paneKey !== paneKey) {
          return
        }
        if (turnCompleted) {
          if (isTerminalNewTurn(change)) {
            invalidate(refusal(`because caller terminal ${paneKey} started a new turn`))
          }
          return
        }
        if (
          change.kind !== 'moved' ||
          (change.transition !== 'turn-finished' && change.transition !== 'errored')
        ) {
          return
        }
        turnCompleted = true
        addTimer(settleMs, () => {
          if (isTerminalInTurn(phaseOf(paneKey))) {
            invalidate(refusal(`while caller terminal ${paneKey} is in an active turn`))
            return
          }
          fire()
        })
      })
    )
    addTimer(this.deps.maxDeferMs ?? DEFAULT_MAX_DEFER_MS, () => invalidate())
  }
}
