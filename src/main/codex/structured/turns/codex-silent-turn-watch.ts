import { readCodexThreadId, readCodexTurnId } from '../../app-server/codex-structured-thread-facts'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import type { KeptCodexTurn } from '../threads/codex-kept-turn-ordinals'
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
const TEXT_ITEM_TYPES: ReadonlySet<string> = new Set([
  'userMessage',
  'agentMessage',
  'reasoning',
  'plan'
])

const TERMINAL_ITEM_STATUSES: ReadonlySet<unknown> = new Set(['completed', 'failed', 'declined'])

function isToolItemType(type: unknown): boolean {
  return typeof type === 'string' && !TEXT_ITEM_TYPES.has(type)
}

/** Interrupts the primary turn after a full budget with no progress and nothing it waits on. */
export class CodexSilentTurnWatch {
  private turnId: string | null = null
  private activeSinceCheck = false
  private readonly openToolItemIds = new Set<string>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private recovering = false
  private recoveryAbort: AbortController | null = null
  private retryEscalation = false
  private disposed = false

  constructor(
    private readonly session: CodexSession,
    private readonly isCurrent: () => boolean,
    private readonly logger?: StructuredAgentSessionLogger
  ) {}

  observeTurnStarted(turnId: string, openToolItemIds: readonly string[] = []): void {
    this.reset()
    this.turnId = turnId
    for (const id of openToolItemIds) {
      this.openToolItemIds.add(`item:${id}`)
    }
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
      if (typeof item.id === 'string' && isToolItemType(item.type)) {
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

  /** A hold suspends the budget; the turn gets a fresh one once nothing holds it. */
  syncHolds(): void {
    if (this.disposed || this.turnId === null || this.recovering) {
      return
    }
    if (this.isHeld()) {
      this.clearTimer()
    } else if (!this.timer) {
      this.activeSinceCheck = false
      this.arm()
    }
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
    this.retryEscalation = false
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
    this.timer = setTimeout(() => void this.tick(), CODEX_SILENT_TURN_BUDGET_MS)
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
      (session.abortedTurnIds?.has(turnId) && !this.retryEscalation) ||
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
    const { session, logger } = this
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
    logger?.warn('codex turn went silent; interrupting it', {
      scope: 'codex-silent-turn',
      turnId: targetTurnId
    })
    try {
      await interruptCodexTurn({
        session,
        threadId: session.threadId,
        turnId: targetTurnId,
        requestTimeoutMs: CODEX_SILENT_TURN_INTERRUPT_TIMEOUT_MS,
        fromSilentTurnWatch: true
      })
    } catch (error) {
      logger?.warn('interrupting a silent codex turn failed', {
        scope: 'codex-silent-turn',
        turnId: targetTurnId,
        error
      })
    }
    const deadline = Date.now() + CODEX_SILENT_TURN_CONFIRM_MS
    while (stillCurrent() && deadline > Date.now()) {
      await session.turnOpenWaits.wait(targetTurnId, deadline - Date.now(), abort.signal)
    }
    // Interrupted and marked aborted: escalate even if work appeared meanwhile.
    if (stillCurrent()) {
      const closed = await session
        .forceCloseUnexpected?.(
          new Error('codex turn stopped responding after interrupt timed out')
        )
        .catch(() => false)
      // A refused close (e.g. a shared server's lease) retries after another full budget.
      this.retryEscalation = closed === false && this.recoveryAbort === abort
    }
    if (this.recoveryAbort === abort) {
      this.recovering = false
      this.recoveryAbort = null
      if (this.retryEscalation) {
        this.syncHolds()
      }
    }
  }
}

/** A kept turn still running is watched as if it started live, holding its open tools. */
export function watchCodexSilentTurns(
  session: CodexSession,
  sessions: ReadonlyMap<string, CodexSession>,
  sessionId: string,
  keptTurns: readonly KeptCodexTurn[],
  deps: { logger?: StructuredAgentSessionLogger }
): CodexSilentTurnWatch {
  const isCurrent = (): boolean => sessions.get(sessionId) === session && !session.ended
  const watch = new CodexSilentTurnWatch(session, isCurrent, deps.logger)
  const kept = keptTurns.findLast(
    (turn) => turn.threadId === session.threadId && session.activeTurnIds?.has(turn.turnId)
  )
  if (kept) {
    const open = kept.items.filter(
      (item) => isToolItemType(item.type) && !TERMINAL_ITEM_STATUSES.has(item.status)
    )
    watch.observeTurnStarted(
      kept.turnId,
      open.map((item) => item.id)
    )
  }
  return watch
}
