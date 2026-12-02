import { readCodexThreadId, readCodexTurnId } from '../../app-server/codex-structured-thread-facts'
import type {
  CodexSession,
  CodexStructuredSessionAdapterDeps
} from '../session-lifecycle/codex-structured-session-state'
import { readRecord } from '../../app-server/codex-item-field-readers'
import { interruptCodexTurn } from './codex-structured-turn-cancellation'

export const CODEX_SILENT_TURN_BUDGET_MS = 10 * 60 * 1000
export const CODEX_SILENT_TURN_INTERRUPT_TIMEOUT_MS = 10_000
export const CODEX_SILENT_TURN_CONFIRM_MS = 10_000

/** Status and account frames arrive while a hung turn makes no progress. */
const NON_PROGRESS_METHODS: ReadonlySet<string> = new Set([
  'thread/status/changed',
  'thread/tokenUsage/updated',
  'account/rateLimits/updated',
  'configWarning',
  'skills/changed',
  'remoteControl/status/changed'
])
const TEXT_ITEM_TYPES: ReadonlySet<string> = new Set(['agentMessage', 'reasoning', 'plan'])

type CodexSilentTurnWatchDeps = Pick<
  CodexStructuredSessionAdapterDeps,
  'silentTurnBudgetMs' | 'silentTurnInterruptTimeoutMs' | 'silentTurnConfirmMs' | 'logger'
>

/** Interrupts the primary turn after a full budget with no progress and nothing it waits on. */
export class CodexSilentTurnWatch {
  private turnId: string | null = null
  private activeSinceCheck = false
  private readonly openToolItemIds = new Set<string>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private recovering = false
  private recoveryAbort: AbortController | null = null
  private disposed = false

  constructor(
    private readonly session: CodexSession,
    private readonly isCurrent: () => boolean,
    private readonly deps: CodexSilentTurnWatchDeps = {}
  ) {}

  observeTurnStarted(turnId: string): void {
    this.reset()
    this.turnId = turnId
    this.syncHolds()
  }

  observeNotification(threadId: string, method: string, params: unknown): void {
    if (this.disposed || threadId !== this.session.threadId || NON_PROGRESS_METHODS.has(method)) {
      return
    }
    if (method === 'turn/started') {
      const turnId = readCodexTurnId(params)
      if (turnId && (readCodexThreadId(params) ?? threadId) === threadId) {
        this.observeTurnStarted(turnId)
      }
      return
    }
    if (method === 'turn/completed') {
      if (readCodexTurnId(params) === this.turnId) {
        this.reset()
      }
      return
    }
    const p = readRecord(params)
    if (method === 'item/started' || method === 'item/completed') {
      const item = readRecord(p.item)
      if (item.type === 'userMessage') {
        return
      }
      if (typeof item.id === 'string' && !TEXT_ITEM_TYPES.has(String(item.type))) {
        this.trackTool(`item:${item.id}`, method === 'item/started')
      }
    } else if (method === 'hook/started' || method === 'hook/completed') {
      const id = readRecord(p.run).id
      if (typeof id === 'string') {
        this.trackTool(`hook:${id}`, method === 'hook/started')
      }
    }
    this.activeSinceCheck = true
  }

  /** Arms the budget once nothing holds the turn; a running timer re-checks holds when it fires. */
  syncHolds(): void {
    if (this.disposed || this.turnId === null || this.recovering || this.timer || this.isHeld()) {
      return
    }
    this.activeSinceCheck = false
    this.arm()
  }

  /** Explicit Stop owns the turn's outcome; the watch never escalates past it. */
  cancelForExplicitStop(stoppedTurnId?: string): void {
    if (stoppedTurnId === undefined || stoppedTurnId === this.turnId) {
      this.reset()
    }
  }

  dispose(): void {
    this.disposed = true
    this.reset()
  }

  private reset(): void {
    this.clearTimer()
    this.recoveryAbort?.abort()
    this.recoveryAbort = null
    this.recovering = false
    this.turnId = null
    this.openToolItemIds.clear()
  }

  private trackTool(key: string, open: boolean): void {
    if (open) {
      this.openToolItemIds.add(key)
    } else {
      this.openToolItemIds.delete(key)
    }
  }

  private isHeld(): boolean {
    return (
      this.openToolItemIds.size > 0 ||
      this.session.prompts.sizes.prompts > 0 ||
      this.session.backgroundTasks.hasLiveWork()
    )
  }

  private arm(): void {
    const budgetMs = this.deps.silentTurnBudgetMs ?? CODEX_SILENT_TURN_BUDGET_MS
    this.timer = setTimeout(() => void this.tick(), budgetMs)
    this.timer.unref?.()
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  private async tick(): Promise<void> {
    this.timer = null
    const { session } = this
    const turnId = this.turnId
    if (
      this.disposed ||
      !this.isCurrent() ||
      turnId === null ||
      this.recovering ||
      !session.activeTurnIds?.has(turnId) ||
      session.abortedTurnIds?.has(turnId) ||
      this.isHeld()
    ) {
      return
    }
    if (this.activeSinceCheck) {
      this.activeSinceCheck = false
      this.arm()
      return
    }
    await this.recover(turnId)
  }

  private async recover(targetTurnId: string): Promise<void> {
    const { session, deps } = this
    this.recovering = true
    const abort = new AbortController()
    this.recoveryAbort = abort
    // Steers must not join the turn being interrupted.
    session.abortedTurnIds?.add(targetTurnId)
    const stillCurrent = (): boolean =>
      !this.disposed &&
      this.turnId === targetTurnId &&
      session.activeTurnIds?.has(targetTurnId) === true &&
      this.isCurrent()
    deps.logger?.warn('codex turn went silent; interrupting it', {
      scope: 'codex-silent-turn',
      turnId: targetTurnId
    })
    try {
      await interruptCodexTurn({
        session,
        threadId: session.threadId,
        turnId: targetTurnId,
        requestTimeoutMs:
          deps.silentTurnInterruptTimeoutMs ?? CODEX_SILENT_TURN_INTERRUPT_TIMEOUT_MS,
        fromSilentTurnWatch: true
      })
    } catch (error) {
      deps.logger?.warn('interrupting a silent codex turn failed', {
        scope: 'codex-silent-turn',
        turnId: targetTurnId,
        error
      })
    }
    const deadline = Date.now() + (deps.silentTurnConfirmMs ?? CODEX_SILENT_TURN_CONFIRM_MS)
    while (stillCurrent() && deadline > Date.now()) {
      await session.turnOpenWaits.wait(targetTurnId, deadline - Date.now(), abort.signal)
    }
    if (stillCurrent() && !this.isHeld()) {
      void session.forceCloseUnexpected?.(
        new Error('codex turn stopped responding after interrupt timed out')
      )
    }
    if (this.recoveryAbort === abort) {
      this.recovering = false
      this.recoveryAbort = null
    }
  }
}

/** A kept turn still running is watched as if it started live; replayed frames then settle it. */
export function watchCodexSilentTurns(
  session: CodexSession,
  sessions: ReadonlyMap<string, CodexSession>,
  sessionId: string,
  deps: CodexSilentTurnWatchDeps
): CodexSilentTurnWatch {
  const isCurrent = (): boolean => sessions.get(sessionId) === session && !session.ended
  const watch = new CodexSilentTurnWatch(session, isCurrent, deps)
  const keptRunningTurn = [...(session.activeTurnIds ?? [])].at(-1)
  if (keptRunningTurn) {
    watch.observeTurnStarted(keptRunningTurn)
  }
  return watch
}
