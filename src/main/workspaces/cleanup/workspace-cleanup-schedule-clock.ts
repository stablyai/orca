import {
  awakeMsOf,
  scheduledDelayAfterRun,
  BACKLOG_DELAY_MS
} from './workspace-cleanup-run-schedule'
import { getRuntimeDesktopSurface } from '../../runtime/construction/runtime-desktop-surface'
import {
  normalizeWorkspaceCleanupSchedule,
  nextWorkspaceCleanupScheduleAt,
  type WorkspaceCleanupScheduleStatus
} from '../../../shared/workspace-cleanup/workspace-cleanup-schedule'
import type { WorkspaceCleanupRunTrigger } from '../../../shared/workspace-cleanup/workspace-cleanup-run'

const HOUR_MS = 3_600_000

type ScheduleDeps = {
  readSchedule: () => unknown
  readLastFinishedAt: () => Promise<number>
  readStartupDelay?: () => Promise<number>
  hasWork: () => boolean
  hasWorkspaceRules: () => boolean
  hasBacklog?: () => boolean
  chatHistoryDueAt: () => number
  run: (trigger: WorkspaceCleanupRunTrigger) => Promise<void>
}

/** One timer on the owning host; no Git or filesystem probes while waiting for a time or idle gate. */
export class WorkspaceCleanupScheduleClock {
  private readonly startupAt = Date.now()
  private startupComplete = false
  private startupNotBeforeAt = this.startupAt + 120_000
  private hourlyNotBeforeAt = 0
  private lastFinishedAt = 0
  private lastCheckedAt = 0
  private timer: ReturnType<typeof setTimeout> | null = null
  private nextRunAt: number | null = null
  private nextTrigger: WorkspaceCleanupRunTrigger | null = null
  private waitingFor: WorkspaceCleanupScheduleStatus['waitingFor'] = null
  private started = false

  constructor(private readonly deps: ScheduleDeps) {}

  async start(): Promise<void> {
    this.started = true
    try {
      this.lastFinishedAt = Math.max(this.lastFinishedAt, await this.deps.readLastFinishedAt())
      if (this.deps.readStartupDelay) {
        this.startupNotBeforeAt = Math.max(
          this.startupNotBeforeAt,
          Date.now() + (await this.deps.readStartupDelay())
        )
      }
    } catch (error) {
      console.warn('[workspace-cleanup] Could not read prior schedule run', error)
    }
    if (this.started) {
      this.reconcile()
    }
  }

  stop(): void {
    this.started = false
    if (this.timer) {
      clearTimeout(this.timer)
    }
    this.timer = null
    this.nextRunAt = null
  }

  rulesChanged(): void {
    if (normalizeWorkspaceCleanupSchedule(this.deps.readSchedule()).mode === 'hourly') {
      this.schedule(10_000, 'settings')
    } else {
      this.reconcile()
    }
  }

  changed(): void {
    this.waitingFor = null
    this.reconcile()
  }

  finished(at: number, metrics?: { ranMs: number; backlog: boolean; nextDelayMs?: number }): void {
    if (metrics) {
      this.hourlyNotBeforeAt =
        at + (metrics.nextDelayMs ?? scheduledDelayAfterRun(metrics.ranMs, metrics.backlog))
    }
    this.lastFinishedAt = at
    this.startupComplete = true
    this.waitingFor = null
    if (this.started && this.nextTrigger !== 'settings') {
      this.reconcile()
    }
  }

  status(): WorkspaceCleanupScheduleStatus {
    const schedule = normalizeWorkspaceCleanupSchedule(this.deps.readSchedule())
    let next = this.nextRunAt
    if (next !== null && !this.deps.hasWork()) {
      next = null
    }
    if (
      next !== null &&
      schedule.mode === 'hourly' &&
      !this.waitingFor &&
      !this.deps.hasWorkspaceRules() &&
      this.nextTrigger === 'hourly'
    ) {
      const due = this.deps.chatHistoryDueAt()
      if (due > next) {
        next += Math.ceil((due - next) / HOUR_MS) * HOUR_MS
      }
    }
    return {
      schedule,
      idleSupported: typeof getRuntimeDesktopSurface().isIdleForWorkspaceCleanup === 'function',
      waitingFor: this.waitingFor,
      nextRunAt: next
    }
  }

  private reconcile(): void {
    if (this.timer) {
      clearTimeout(this.timer)
    }
    this.timer = null
    this.nextRunAt = null
    if (!this.started || !this.deps.hasWork()) {
      return
    }
    const schedule = normalizeWorkspaceCleanupSchedule(this.deps.readSchedule())
    let next = nextWorkspaceCleanupScheduleAt({
      schedule,
      now: Date.now(),
      lastFinishedAt:
        schedule.mode === 'hourly'
          ? Math.max(this.lastFinishedAt, this.lastCheckedAt)
          : this.lastFinishedAt,
      startupAt: this.startupAt,
      startupComplete: this.startupComplete
    })
    if (
      next !== null &&
      schedule.mode === 'hourly' &&
      this.startupComplete &&
      this.deps.hasBacklog?.()
    ) {
      next = Math.min(next, Math.max(this.lastFinishedAt, this.lastCheckedAt) + BACKLOG_DELAY_MS)
    }
    if (next !== null) {
      this.schedule(
        Math.max(
          0,
          Math.max(
            this.startupComplete ? next : Math.max(next, this.startupAt + 120_000),
            schedule.mode === 'hourly' ? this.hourlyNotBeforeAt : 0,
            schedule.mode === 'hourly' && !this.startupComplete ? this.startupNotBeforeAt : 0
          ) - Date.now()
        ),
        schedule.mode === 'startup' || (schedule.mode === 'hourly' && !this.startupComplete)
          ? 'startup'
          : 'hourly'
      )
    }
  }

  private schedule(delay: number, trigger: WorkspaceCleanupRunTrigger): void {
    if (!this.started) {
      return
    }
    if (this.timer) {
      clearTimeout(this.timer)
    }
    this.nextRunAt = Date.now() + delay
    this.nextTrigger = trigger
    this.timer = setTimeout(() => {
      this.timer = null
      this.nextTrigger = null
      void this.tick(trigger)
    }, delay)
    this.timer.unref?.()
  }

  private async tick(trigger: WorkspaceCleanupRunTrigger): Promise<void> {
    try {
      if (!this.started || !this.deps.hasWork()) {
        return
      }
      const schedule = normalizeWorkspaceCleanupSchedule(this.deps.readSchedule())
      if (trigger === 'settings' && schedule.mode !== 'hourly') {
        return
      }
      if (schedule.onlyWhenIdle) {
        const idle = getRuntimeDesktopSurface().isIdleForWorkspaceCleanup?.(
          schedule.idleMinutes * 60
        )
        if (idle !== true) {
          this.waitingFor = idle === false ? 'idle' : 'idle-unavailable'
          this.schedule(60_000, trigger)
          return
        }
      }
      this.waitingFor = null
      this.lastCheckedAt = Date.now()
      const ranMs = await awakeMsOf(() => this.deps.run(trigger))
      this.hourlyNotBeforeAt = Math.max(
        this.hourlyNotBeforeAt,
        Date.now() + scheduledDelayAfterRun(ranMs, this.deps.hasBacklog?.() ?? false)
      )
      this.finished(Date.now())
    } catch (error) {
      console.error('[workspace-cleanup] Scheduled run failed', error)
      if (this.started && this.deps.hasWork() && !this.timer) {
        this.schedule(60_000, trigger)
      }
    } finally {
      if (this.started && !this.timer) {
        this.reconcile()
      }
    }
  }
}
