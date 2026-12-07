import type {
  WakaTimeActivityEvent,
  WakaTimeCategory,
  WakaTimeOpenProject,
  WakaTimeRelayTargetMode
} from '../../shared/wakatime/wakatime-types'

const MIN_DELAY_MS = 45_000
const MAX_DELAY_MS = 30 * 60_000
const SECONDARY_PROJECT_PROBABILITY = 0.28
const TERTIARY_PROJECT_PROBABILITY = 0.08

function buildProjectSignature(projects: readonly WakaTimeOpenProject[]): string {
  return projects
    .map(
      (item) =>
        `${item.project}|${item.projectFolder}|${item.branch ?? ''}|${item.isRemote ? '1' : '0'}`
    )
    .join('\n')
}

function projectKey(item: WakaTimeOpenProject): string {
  return `${item.project.toLowerCase()}::${item.projectFolder}`
}

export class WakaTimeRelayScheduler {
  private openProjects: WakaTimeOpenProject[] = []
  private selectedProjects: WakaTimeOpenProject[] = []
  private targetMode: WakaTimeRelayTargetMode = 'open'
  private timer: ReturnType<typeof setTimeout> | null = null
  private active = false
  private minIntervalMs = 60_000
  private maxIntervalMs = 5 * 60_000
  private readonly projectWeights = new Map<string, number>()
  private focusProjectKey: string | null = null
  private focusTicksRemaining = 0

  constructor(
    private readonly onEmit: (event: WakaTimeActivityEvent) => void,
    private readonly random: () => number = Math.random
  ) {}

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
    this.syncProjectWeights()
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
    intervalMaxMinutes?: number
    targetMode?: WakaTimeRelayTargetMode
    selectedProjects?: readonly WakaTimeOpenProject[]
  }): void {
    const wasActive = this.active
    const prevTargetMode = this.targetMode
    const prevSelectedSignature = buildProjectSignature(this.selectedProjects)
    const nextMinMs = Math.max(60_000, Math.min(MAX_DELAY_MS, options.intervalMinutes * 60_000))
    const rawMaxMinutes = options.intervalMaxMinutes ?? options.intervalMinutes
    const nextMaxMs = Math.max(nextMinMs, Math.min(MAX_DELAY_MS, rawMaxMinutes * 60_000))
    const intervalChanged = this.minIntervalMs !== nextMinMs || this.maxIntervalMs !== nextMaxMs

    this.active = options.active
    this.minIntervalMs = nextMinMs
    this.maxIntervalMs = nextMaxMs
    if (options.targetMode) {
      this.targetMode = options.targetMode
    }
    if (options.selectedProjects) {
      this.selectedProjects = [...options.selectedProjects]
      this.syncProjectWeights()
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
    this.projectWeights.clear()
    this.focusProjectKey = null
    this.focusTicksRemaining = 0
  }

  private computeNextDelayMs(): number {
    if (this.maxIntervalMs > this.minIntervalMs) {
      // Soft triangular distribution so intervals cluster naturally inside [min, max] with sub-minute jitter.
      const factor = (this.random() + this.random()) / 2
      return Math.round(this.minIntervalMs + factor * (this.maxIntervalMs - this.minIntervalMs))
    }
    const jitterRatio = 0.75 + this.random() * 0.5
    return Math.max(
      MIN_DELAY_MS,
      Math.min(MAX_DELAY_MS, Math.round(this.minIntervalMs * jitterRatio))
    )
  }

  private scheduleNext(): void {
    if (!this.active || this.timer) {
      return
    }
    const delayMs = this.computeNextDelayMs()
    this.timer = setTimeout(() => {
      this.timer = null
      if (!this.active) {
        return
      }
      this.emitRelayTick()
      this.scheduleNext()
    }, delayMs)
  }

  private emitRelayTick(): void {
    if (this.targetMode === 'selected') {
      const batch = this.pickSelectedProjectsForTick()
      const nowMs = Date.now()
      for (let i = 0; i < batch.length; i++) {
        // Stagger secondary heartbeats by a few seconds so multi-project ticks never share an exact timestamp.
        const staggerMs = i === 0 ? 0 : Math.round(i * 18_000 + 4_000 + this.random() * 14_000)
        this.emitForProject(batch[i], (nowMs - staggerMs) / 1000)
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

  private syncProjectWeights(): void {
    const activeKeys = new Set<string>()
    for (const item of this.selectedProjects) {
      const key = projectKey(item)
      activeKeys.add(key)
      if (!this.projectWeights.has(key)) {
        // Assign uneven session affinity (1..5) so some repos naturally receive more time than others.
        this.projectWeights.set(key, 1 + this.random() * 4)
      }
    }
    for (const key of this.projectWeights.keys()) {
      if (!activeKeys.has(key)) {
        this.projectWeights.delete(key)
      }
    }
    if (this.focusProjectKey && !activeKeys.has(this.focusProjectKey)) {
      this.focusProjectKey = null
      this.focusTicksRemaining = 0
    }
  }

  private pickWeighted(
    candidates: readonly WakaTimeOpenProject[],
    excludeKeys?: ReadonlySet<string>
  ): WakaTimeOpenProject | null {
    const pool = excludeKeys
      ? candidates.filter((item) => !excludeKeys.has(projectKey(item)))
      : candidates
    if (pool.length === 0) {
      return null
    }
    let totalWeight = 0
    for (const item of pool) {
      totalWeight += this.projectWeights.get(projectKey(item)) ?? 1
    }
    let roll = this.random() * totalWeight
    for (const item of pool) {
      roll -= this.projectWeights.get(projectKey(item)) ?? 1
      if (roll <= 0) {
        return item
      }
    }
    return pool.at(-1) ?? null
  }

  private pickSelectedProjectsForTick(): WakaTimeOpenProject[] {
    if (this.selectedProjects.length <= 1) {
      return [...this.selectedProjects]
    }
    let primary = this.focusProjectKey
      ? (this.selectedProjects.find((item) => projectKey(item) === this.focusProjectKey) ?? null)
      : null
    if (!primary || this.focusTicksRemaining <= 0) {
      const excludePrev = this.focusProjectKey ? new Set([this.focusProjectKey]) : undefined
      primary = this.pickWeighted(this.selectedProjects, excludePrev) ?? this.selectedProjects[0]
      this.focusProjectKey = projectKey(primary)
      this.focusTicksRemaining = 3 + Math.floor(this.random() * 7)
    }
    this.focusTicksRemaining = Math.max(0, this.focusTicksRemaining - 1)

    const picked: WakaTimeOpenProject[] = [primary]
    const pickedKeys = new Set<string>([projectKey(primary)])

    if (this.random() < SECONDARY_PROJECT_PROBABILITY) {
      const secondary = this.pickWeighted(this.selectedProjects, pickedKeys)
      if (secondary) {
        picked.push(secondary)
        pickedKeys.add(projectKey(secondary))
        if (this.selectedProjects.length >= 3 && this.random() < TERTIARY_PROJECT_PROBABILITY) {
          const tertiary = this.pickWeighted(this.selectedProjects, pickedKeys)
          if (tertiary) {
            picked.push(tertiary)
          }
        }
      }
    }
    return picked
  }

  private pickCategory(): WakaTimeCategory {
    const roll = this.random()
    if (roll < 0.78) {
      return 'coding'
    }
    if (roll < 0.88) {
      return 'debugging'
    }
    if (roll < 0.95) {
      return 'code reviewing'
    }
    return 'researching'
  }

  private emitForProject(item: WakaTimeOpenProject, time?: number): void {
    this.onEmit({
      entity: item.project ? `Orca (${item.project})` : 'Orca',
      entityType: 'app',
      category: this.targetMode === 'selected' ? this.pickCategory() : 'coding',
      source: 'relay',
      isWrite: true,
      project: item.project,
      projectFolder: item.projectFolder || undefined,
      branch: item.branch,
      isRemote: item.isRemote,
      time
    })
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }
}
