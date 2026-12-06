import type {
  WakaTimeActivityEvent,
  WakaTimeOpenProject
} from '../../shared/wakatime/wakatime-types'

export class WakaTimeRelayScheduler {
  private openProjects: WakaTimeOpenProject[] = []
  private timer: ReturnType<typeof setTimeout> | null = null
  private active = false
  private intervalMs = 120_000

  constructor(private readonly onEmit: (event: WakaTimeActivityEvent) => void) {}

  public get isActive(): boolean {
    return this.active
  }

  public get openProjectCount(): number {
    return this.openProjects.length
  }

  public setOpenProjects(projects: readonly WakaTimeOpenProject[]): void {
    this.openProjects = [...projects]
  }

  public configure(options: { active: boolean; intervalMinutes: number }): void {
    const wasActive = this.active
    const nextIntervalMs = Math.max(60_000, Math.min(30 * 60_000, options.intervalMinutes * 60_000))
    const intervalChanged = this.intervalMs !== nextIntervalMs
    this.active = options.active
    this.intervalMs = nextIntervalMs

    if (!this.active) {
      this.clearTimer()
      return
    }
    if (!wasActive) {
      this.emitRelayTick()
      this.scheduleNext()
      return
    }
    if (intervalChanged) {
      this.clearTimer()
      this.scheduleNext()
    }
  }

  public dispose(): void {
    this.active = false
    this.clearTimer()
    this.openProjects = []
  }

  private scheduleNext(): void {
    if (!this.active || this.timer) {
      return
    }
    this.timer = setTimeout(() => {
      this.timer = null
      if (!this.active) {
        return
      }
      this.emitRelayTick()
      this.scheduleNext()
    }, this.intervalMs)
  }

  private emitRelayTick(): void {
    if (this.openProjects.length === 0) {
      this.onEmit({
        entity: 'Orca',
        entityType: 'app',
        category: 'coding',
        source: 'relay',
        isWrite: true
      })
      return
    }
    for (const item of this.openProjects) {
      this.onEmit({
        entity: item.project ? `Orca (${item.project})` : 'Orca',
        entityType: 'app',
        category: 'coding',
        source: 'relay',
        isWrite: true,
        project: item.project,
        projectFolder: item.projectFolder,
        branch: item.branch,
        isRemote: item.isRemote
      })
    }
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }
}
