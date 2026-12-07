import type {
  WakaTimeActivityEvent,
  WakaTimeOpenProject,
  WakaTimeRelayTargetMode
} from '../../shared/wakatime/wakatime-types'

function buildProjectSignature(projects: readonly WakaTimeOpenProject[]): string {
  return projects
    .map(
      (item) =>
        `${item.project}|${item.projectFolder}|${item.branch ?? ''}|${item.isRemote ? '1' : '0'}`
    )
    .join('\n')
}

export class WakaTimeRelayScheduler {
  private openProjects: WakaTimeOpenProject[] = []
  private selectedProjects: WakaTimeOpenProject[] = []
  private targetMode: WakaTimeRelayTargetMode = 'open'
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

  public get relayProjectNames(): string[] {
    const source = this.targetMode === 'selected' ? this.selectedProjects : this.openProjects
    return source.map((item) => item.project).filter((name) => name.length > 0)
  }

  public setOpenProjects(projects: readonly WakaTimeOpenProject[]): void {
    this.openProjects = [...projects]
  }

  public setSelectedProjects(projects: readonly WakaTimeOpenProject[]): void {
    const prevSignature = buildProjectSignature(this.selectedProjects)
    this.selectedProjects = [...projects]
    const nextSignature = buildProjectSignature(this.selectedProjects)
    if (
      this.active &&
      this.targetMode === 'selected' &&
      prevSignature !== nextSignature &&
      this.selectedProjects.length > 0
    ) {
      this.emitRelayTick()
    }
  }

  public configure(options: {
    active: boolean
    intervalMinutes: number
    targetMode?: WakaTimeRelayTargetMode
    selectedProjects?: readonly WakaTimeOpenProject[]
  }): void {
    const wasActive = this.active
    const prevTargetMode = this.targetMode
    const prevSelectedSignature = buildProjectSignature(this.selectedProjects)
    const nextIntervalMs = Math.max(60_000, Math.min(30 * 60_000, options.intervalMinutes * 60_000))
    const intervalChanged = this.intervalMs !== nextIntervalMs

    this.active = options.active
    this.intervalMs = nextIntervalMs
    if (options.targetMode) {
      this.targetMode = options.targetMode
    }
    if (options.selectedProjects) {
      this.selectedProjects = [...options.selectedProjects]
    }

    if (!this.active) {
      this.clearTimer()
      return
    }
    if (!wasActive) {
      this.emitRelayTick()
      this.scheduleNext()
      return
    }
    const targetsChanged =
      prevTargetMode !== this.targetMode ||
      (this.targetMode === 'selected' &&
        prevSelectedSignature !== buildProjectSignature(this.selectedProjects))
    if (targetsChanged) {
      this.emitRelayTick()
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
    this.selectedProjects = []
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
    if (this.targetMode === 'selected') {
      for (const item of this.selectedProjects) {
        this.emitForProject(item)
      }
      return
    }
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
      this.emitForProject(item)
    }
  }

  private emitForProject(item: WakaTimeOpenProject): void {
    this.onEmit({
      entity: item.project ? `Orca (${item.project})` : 'Orca',
      entityType: 'app',
      category: 'coding',
      source: 'relay',
      isWrite: true,
      project: item.project,
      projectFolder: item.projectFolder || undefined,
      branch: item.branch,
      isRemote: item.isRemote
    })
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }
}
