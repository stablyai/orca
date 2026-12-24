import { readProcessTable } from '../../pty/process-retirement/pty-descendant-termination'
import {
  isWindowsProcessTableAvailable,
  readWindowsProcessIdentityTableFresh
} from '../../windows/windows-process-table'
import type { HostPressureLevel } from '../../../shared/terminal/pty/admission/spawn-admission-contract'
import { hostedProviderOwners } from '../server/hosted-provider-owners'
import {
  countDescendantsByRoot,
  createProcessGrowthState,
  DEFAULT_PROCESS_GROWTH_LIMITS,
  evaluateProcessGrowth,
  type ProcessGrowthLimits,
  type ProcessGrowthTrip
} from './process-growth-breaker'

type ProcessRow = { pid: number; ppid: number }

const ACTIVE_SAMPLE_INTERVAL_MS = 5_000
const IDLE_SAMPLE_INTERVAL_MS = 30_000
const MAX_REPORTED_TRIPS = 5

/** Return null when process inventory cannot be read. */
export async function readDaemonProcessRows(): Promise<ProcessRow[] | null> {
  try {
    if (process.platform === 'win32') {
      return isWindowsProcessTableAvailable() ? await readWindowsProcessIdentityTableFresh() : null
    }
    return (await readProcessTable()).rows
  } catch {
    return null
  }
}

export type RunawayTerminal = ProcessGrowthTrip & { scopeId: string }

type DaemonProcessGrowthMonitorOptions = {
  listSessions: () => readonly { sessionId: string; pid: number | null }[]
  recentAutomaticWork: () => boolean
  /** Avoid idle process-table reads on observe-only hosts. */
  sampleWhenIdle: boolean
  onLevelChanged: (level: HostPressureLevel) => void
  onTrip: (trips: readonly ProcessGrowthTrip[]) => void
  /** Repeats while a terminal's storm lasts; the next sample waits for it. */
  onRunaway?: (terminals: readonly RunawayTerminal[]) => Promise<void>
  readRows?: () => Promise<ProcessRow[] | null>
  rootPid?: number
  /** Subtrees started here for another owner; their growth is not this host's terminal work. */
  excludedRoots?: () => ReadonlySet<number>
  limits?: ProcessGrowthLimits
  now?: () => number
}

/** Report descendant growth to admission control and containment; never signals a process itself. */
export class DaemonProcessGrowthMonitor {
  private readonly state = createProcessGrowthState()
  private readonly limits: ProcessGrowthLimits
  private readonly now: () => number
  private readonly readRows: () => Promise<ProcessRow[] | null>
  private currentLevel: HostPressureLevel = 'unknown'
  private rising = false
  private timer: ReturnType<typeof setTimeout> | null = null
  private stopped = false

  constructor(private readonly options: DaemonProcessGrowthMonitorOptions) {
    this.limits = options.limits ?? DEFAULT_PROCESS_GROWTH_LIMITS
    this.now = options.now ?? Date.now
    this.readRows = options.readRows ?? readDaemonProcessRows
  }

  get level(): HostPressureLevel {
    return this.currentLevel
  }

  start(): void {
    this.schedule()
  }

  stop(): void {
    this.stopped = true
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  async sample(): Promise<void> {
    const sessions = this.options.listSessions().filter((session) => session.pid !== null)
    if (sessions.length === 0) {
      this.setLevel('ok')
      return
    }
    const rows = await this.readRows()
    if (this.stopped) {
      return
    }
    const rootPid = this.options.rootPid ?? process.pid
    const sessionPids = sessions.map((session) => session.pid ?? 0)
    const counts = rows
      ? countDescendantsByRoot(
          rows,
          [rootPid, ...sessionPids],
          this.options.excludedRoots?.() ?? hostedProviderOwners
        )
      : null
    let hostDescendants = counts?.get(rootPid) ?? null
    if (rows && counts && hostDescendants !== null) {
      // Adopted sessions live under a reparented terminal host rather than rootPid; include their trees once.
      const parentByPid = new Map(rows.map((row) => [row.pid, row.ppid]))
      const covered = new Set<number>([rootPid])
      for (const pid of sessionPids) {
        if (pid <= 0 || covered.has(pid)) {
          continue
        }
        let cursor = parentByPid.get(pid)
        const seen = new Set<number>([pid])
        let underCovered = false
        while (cursor !== undefined && cursor > 0 && !seen.has(cursor)) {
          if (covered.has(cursor)) {
            underCovered = true
            break
          }
          seen.add(cursor)
          cursor = parentByPid.get(cursor)
        }
        if (!underCovered) {
          covered.add(pid)
          hostDescendants += 1 + (counts.get(pid) ?? 0)
        }
      }
    }
    const verdict = evaluateProcessGrowth(
      this.state,
      {
        atMs: this.now(),
        hostDescendants,
        scopes: new Map(
          counts
            ? sessions.map((session) => [session.sessionId, counts.get(session.pid ?? 0) ?? 0])
            : []
        )
      },
      this.limits
    )
    this.rising = verdict.rising
    const wasCritical = this.currentLevel === 'critical'
    this.setLevel(verdict.level)
    if (verdict.level === 'critical' && !wasCritical) {
      this.options.onTrip(
        [...verdict.trips]
          .sort((a, b) => b.growthPerSecond - a.growthPerSecond)
          .slice(0, MAX_REPORTED_TRIPS)
      )
    }
    // A host-wide trip names no terminal, so it never contains one.
    const runaways = verdict.trips.filter(
      (trip): trip is RunawayTerminal =>
        trip.scopeId !== null && trip.descendants >= this.limits.runawayDescendants
    )
    if (runaways.length > 0) {
      await this.options.onRunaway?.(runaways)
    }
  }

  private setLevel(level: HostPressureLevel): void {
    if (level !== this.currentLevel) {
      this.currentLevel = level
      this.options.onLevelChanged(level)
    }
  }

  private schedule(): void {
    if (this.stopped) {
      return
    }
    // Confirm growth with short samples; a large tree alone keeps the slow cadence.
    const confirming = this.rising || this.currentLevel === 'critical'
    const delayMs =
      this.options.recentAutomaticWork() || confirming
        ? ACTIVE_SAMPLE_INTERVAL_MS
        : IDLE_SAMPLE_INTERVAL_MS
    this.timer = setTimeout(() => {
      this.timer = null
      if (!this.options.sampleWhenIdle && !this.options.recentAutomaticWork() && !confirming) {
        this.schedule()
        return
      }
      void this.sample()
        .catch(() => this.setLevel('unknown'))
        .finally(() => this.schedule())
    }, delayMs)
    this.timer.unref?.()
  }
}
