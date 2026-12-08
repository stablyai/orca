import { subscribeSystemPowerLifecycle } from '../../../../power/system-power-lifecycle'
import { shortHash } from '../../db/messages/short-hash'
import { stopReportId } from './worker-turn-stop-report'

/** Model silence threshold while a worker's turn is open and no blocking command is running. */
export const WORKER_MODEL_WAIT_MS = 10 * 60_000

/** Default command wait deadline (55 min) when the command did not set its own timeout. */
export const WORKER_COMMAND_WAIT_MS = 55 * 60_000

/** Max single Node setTimeout delay (~24.8 days); longer waits re-arm incrementally. */
export const MAX_TIMER_DELAY_MS = 2_147_483_647

/** Antigravity keeps its prompt open while waiting on backgrounded run_command calls; Claude and
 *  Codex models cannot wait on a background task without a tool call, so an open turn with no
 *  foreground tool keeps the 10-minute model check even while a background task is alive. */
export function openTurnBackgroundCommandBlocksWorker(agent?: string): boolean {
  return agent === 'antigravity'
}

export type WorkerWaitCommand = {
  /** Durable identity within the worker (journal itemId, taskId, toolUseId, or wait fence). */
  id: string
  /** Command text (or tool name for non-command foreground tools). */
  label?: string
  /** Deliberate daemon (for example Antigravity `IsDaemon: true`): never triggers a deadline. */
  isDaemon?: boolean
  /** Command's own explicit timeout in ms, when declared on the tool input or CLI flags. */
  timeoutMs?: number
  /** When waiting on this command began (epoch ms). */
  startedAt: number
}

export type WorkerWaitInput = {
  agent?: string
  turn: 'open' | 'ended'
  turnKey: string
  waitStartedAt: number
  /** Durable wait anchor within the worker (for example sorted command IDs or origin turn end). */
  waitAnchor?: string
  foregroundCommands: readonly WorkerWaitCommand[]
  backgroundCommands: readonly WorkerWaitCommand[]
}

export type WorkerWaitClassification =
  | {
      kind: 'model'
      thresholdMs: typeof WORKER_MODEL_WAIT_MS
      waitStartedAt: number
      dedupeKey: string
    }
  | {
      kind: 'command'
      deadlineMs: number
      waitStartedAt: number
      commands: readonly WorkerWaitCommand[]
      waitKey: string
    }
  | {
      kind: 'none'
    }

const DURATION_UNITS_MS: Readonly<Record<string, number>> = {
  ms: 1,
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000
}

function durationToMs(
  rawNumber: string,
  unit: string | undefined,
  defaultUnit: 'ms' | 's'
): number | undefined {
  const value = Number(rawNumber)
  if (!Number.isFinite(value) || value <= 0) {
    return undefined
  }
  const factor = DURATION_UNITS_MS[unit?.toLowerCase() ?? defaultUnit]
  if (factor === undefined) {
    return undefined
  }
  const ms = Math.round(value * factor)
  return Number.isFinite(ms) && ms > 0 ? ms : undefined
}

const FLAG_TIMEOUT_MS_RE = /(?:^|\s)--timeout-ms(?:=|\s+)(\d+(?:\.\d+)?)\b/
const FLAG_TIMEOUT_SEC_RE = /(?:^|\s)--timeout-(?:sec|seconds)(?:=|\s+)(\d+(?:\.\d+)?)\b/
const FLAG_TIMEOUT_RE = /(?:^|\s)--timeout(?:=|\s+)(\d+(?:\.\d+)?)(ms|s|m|h|d)?\b/i
const GNU_TIMEOUT_RE =
  /(?:^|[;&|]\s*)timeout\s+(?:-(?:k|s)\s+\S+\s+|--(?:kill-after|signal)(?:=|\s+)\S+\s+|--(?:preserve-status|foreground|verbose)\s+)*(\d+(?:\.\d+)?)(ms|s|m|h|d)?\b/i

/** Extracts an explicit `--timeout` flag or GNU `timeout` duration from a shell command string. */
export function parseCommandTimeoutMs(command: string | undefined): number | undefined {
  if (!command) {
    return undefined
  }
  const msMatch = FLAG_TIMEOUT_MS_RE.exec(command)
  if (msMatch?.[1]) {
    return durationToMs(msMatch[1], 'ms', 'ms')
  }
  const secMatch = FLAG_TIMEOUT_SEC_RE.exec(command)
  if (secMatch?.[1]) {
    return durationToMs(secMatch[1], 's', 's')
  }
  const flagMatch = FLAG_TIMEOUT_RE.exec(command)
  if (flagMatch?.[1]) {
    return durationToMs(flagMatch[1], flagMatch[2], 's')
  }
  const gnuMatch = GNU_TIMEOUT_RE.exec(command)
  if (gnuMatch?.[1]) {
    return durationToMs(gnuMatch[1], gnuMatch[2], 's')
  }
  return undefined
}

function positiveFinite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

/** Resolves a command's explicit timeout from structured tool input fields (Claude Bash `timeout`,
 *  Antigravity `NotificationTimeoutSeconds`, `timeoutMs`/`timeoutSeconds`) or CLI flags. */
export function resolveCommandTimeoutMs(input: unknown, command?: string): number | undefined {
  if (typeof input === 'object' && input !== null && !Array.isArray(input)) {
    const rec = input as Record<string, unknown> // oxlint-disable-line typescript/consistent-type-assertions -- SAFETY: narrowed to non-null non-array object above.
    const directMs = positiveFinite(rec.timeoutMs ?? rec.timeout_ms ?? rec.timeout)
    if (directMs !== undefined) {
      return Math.round(directMs)
    }
    const sec = positiveFinite(
      rec.NotificationTimeoutSeconds ??
        rec.notificationTimeoutSeconds ??
        rec.notification_timeout_seconds ??
        rec.timeoutSeconds ??
        rec.timeout_seconds ??
        rec.DurationSeconds ??
        rec.durationSeconds
    )
    if (sec !== undefined) {
      return Math.round(sec * 1_000)
    }
  }
  return parseCommandTimeoutMs(command)
}

/** Formats a deadline duration concisely (for example `55 min`, `2 h`, `90 s`). */
export function formatDeadlineDuration(ms: number): string {
  if (ms >= 3_600_000 && ms % 3_600_000 === 0) {
    return `${ms / 3_600_000} h`
  }
  if (ms >= 60_000) {
    return `${Math.max(1, Math.round(ms / 60_000))} min`
  }
  return `${Math.max(1, Math.round(ms / 1_000))} s`
}

function effectiveCommandDeadlineMs(commands: readonly WorkerWaitCommand[]): number {
  let earliest = WORKER_COMMAND_WAIT_MS
  let anyExplicit = false
  for (const cmd of commands) {
    const own = cmd.timeoutMs ?? parseCommandTimeoutMs(cmd.label)
    if (own !== undefined && Number.isFinite(own) && own > 0) {
      earliest = anyExplicit ? Math.min(earliest, own) : own
      anyExplicit = true
    }
  }
  return earliest
}

/** ONE shared wait classifier across Antigravity/Neon, Claude, Codex, and Terminal Claude,
 *  for foreground and background commands, open and ended turns. */
export function classifyWorkerWait(input: WorkerWaitInput): WorkerWaitClassification {
  const foreground = input.foregroundCommands.filter((c) => c.isDaemon !== true)
  const background = input.backgroundCommands.filter((c) => c.isDaemon !== true)
  if (input.turn === 'ended') {
    if (background.length === 0) {
      return { kind: 'none' }
    }
    return {
      kind: 'command',
      deadlineMs: effectiveCommandDeadlineMs(background),
      waitStartedAt: input.waitStartedAt,
      commands: background,
      waitKey: input.waitAnchor ?? `${input.turnKey}:${input.waitStartedAt}`
    }
  }
  const blocking = openTurnBackgroundCommandBlocksWorker(input.agent)
    ? [...foreground, ...background]
    : foreground
  if (blocking.length > 0) {
    return {
      kind: 'command',
      deadlineMs: effectiveCommandDeadlineMs(blocking),
      waitStartedAt: input.waitStartedAt,
      commands: blocking,
      waitKey: input.waitAnchor ?? `${input.turnKey}:${input.waitStartedAt}`
    }
  }
  return {
    kind: 'model',
    thresholdMs: WORKER_MODEL_WAIT_MS,
    waitStartedAt: input.waitStartedAt,
    dedupeKey: `model-waiting:${input.turnKey}:${input.waitStartedAt}`
  }
}

export function commandDeadlineWakeId(
  dispatchId: string,
  waitKey: string,
  occurrence: 1 | 2
): string {
  return `msg_cmdwake_${shortHash([dispatchId, waitKey, occurrence])}`
}

export function commandDeadlineLeadId(dispatchId: string, waitKey: string): string {
  return stopReportId(dispatchId, `command-wait-2nd:${waitKey}`)
}

export type SilenceSleepSubscription = (listener: {
  onSuspend: () => void
  onResume: () => void
}) => () => void

/** Tracks OS sleep duration via the shared system power lifecycle so sleep time is excluded from
 *  command deadlines and model-wait timers while Orca is running. Subscribes only while active. */
export class SilenceSleepTracker {
  private suspendedAt: number | null = null
  private totalSleptMs = 0
  private unsubscribe?: () => void

  constructor(
    private readonly now: () => number = Date.now,
    private readonly onResumed?: () => void,
    private readonly subscribe: SilenceSleepSubscription = subscribeSystemPowerLifecycle
  ) {}

  activate(): void {
    if (this.unsubscribe) {
      return
    }
    this.unsubscribe = this.subscribe({
      onSuspend: () => {
        if (this.suspendedAt === null) {
          this.suspendedAt = this.now()
        }
      },
      onResume: () => {
        if (this.suspendedAt !== null) {
          this.totalSleptMs += Math.max(0, this.now() - this.suspendedAt)
          this.suspendedAt = null
          this.onResumed?.()
        }
      }
    })
  }

  deactivate(): void {
    if (!this.unsubscribe) {
      return
    }
    if (this.suspendedAt !== null) {
      this.totalSleptMs += Math.max(0, this.now() - this.suspendedAt)
      this.suspendedAt = null
    }
    this.unsubscribe()
    this.unsubscribe = undefined
  }

  sleptMs(at = this.now()): number {
    return this.totalSleptMs + (this.suspendedAt === null ? 0 : Math.max(0, at - this.suspendedAt))
  }

  isSuspended(): boolean {
    return this.suspendedAt !== null
  }
}
