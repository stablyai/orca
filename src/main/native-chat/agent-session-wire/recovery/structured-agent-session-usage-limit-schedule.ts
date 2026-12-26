import type { HostUsageLimitCut } from './structured-agent-session-usage-limit-chain'
import type { UsageLimitSweepDeps } from './structured-agent-session-host-background'
import type { UsageLimitColdCuts } from './structured-agent-session-usage-limit-cold-cuts'
import {
  isUsageLimitChatOpen,
  openUsageLimitChats
} from './structured-agent-session-usage-limit-disposition'

export function subscribeUsageLimitSettings(args: {
  subscribe: ((listener: () => void) => () => void) | undefined
  enabled: () => boolean
  switchingOn: () => boolean
  onEnabledChanged: () => void
  onDisabled: () => void
  onPublish: () => void
}): (() => void) | undefined {
  let prev = `${args.enabled()}:${args.switchingOn()}`
  return args.subscribe?.(() => {
    const enabled = args.enabled()
    const switching = args.switchingOn()
    const next = `${enabled}:${switching}`
    if (next !== prev) {
      if (prev.startsWith('true:') !== enabled) {
        args.onEnabledChanged()
      }
      prev = next
      if (!enabled || !switching) {
        args.onDisabled()
      }
      args.onPublish()
    }
  })
}

export async function publishScheduledUsageLimits(
  deps: UsageLimitSweepDeps,
  cold: UsageLimitColdCuts,
  activeCut: (id: string, read: HostUsageLimitCut | null) => HostUsageLimitCut | null
): Promise<void> {
  for (const id of deps.sessions.keys()) {
    const cut = await cold.readForSweep(id)
    if (cut !== 'unreadable' && activeCut(id, cut)) {
      deps.publish(id)
    }
  }
}

type UsageLimitSweepScheduleDeps = {
  store: UsageLimitSweepDeps['host']['store']
  cold: UsageLimitColdCuts
  unopenedRoots: UsageLimitSweepDeps['unopenedRoots']
  warn: (message: string, error: unknown) => void
  retainShown: (visible: readonly string[]) => void
  isSessionCachedOrLoaded: (id: string) => boolean
  sweep: (
    candidates: Iterable<string>,
    scopedIds: ReadonlySet<string> | undefined,
    onSwept: ((id: string) => void) | undefined
  ) => Promise<'moved' | 'stale' | undefined>
}

export class UsageLimitSweepSchedule {
  private running = false
  private rerun = false
  private disposed = false
  private pendingHoldIds = new Set<string>()
  private pendingRecoveredIds = new Set<string>()
  private holdWakeScheduled = false

  constructor(private readonly deps: UsageLimitSweepScheduleDeps) {}

  dispose(): void {
    this.disposed = true
    this.pendingHoldIds.clear()
    this.pendingRecoveredIds.clear()
  }

  private hasPending = () => this.pendingHoldIds.size > 0 || this.pendingRecoveredIds.size > 0

  wakeForHold = (sessionId: string, recovered = false): void => {
    if (this.disposed) {
      return
    }
    ;(recovered ? this.pendingRecoveredIds : this.pendingHoldIds).add(sessionId)
    if (!this.holdWakeScheduled) {
      this.holdWakeScheduled = true
      queueMicrotask(() => {
        this.holdWakeScheduled = false
        if (!this.disposed && !this.running && this.hasPending()) {
          this.runPending()
        }
      })
    }
  }

  tick = (): Promise<void> => this.runPass()

  private runPending(): void {
    const next = new Set([...this.pendingHoldIds, ...this.pendingRecoveredIds])
    this.pendingHoldIds = new Set()
    void this.runPass(next)
  }

  private async runPass(
    scopedIds?: Set<string>,
    retryAttribution = true,
    excess: string[] = []
  ): Promise<void> {
    if (this.disposed || this.running) {
      this.rerun ||= !this.disposed && !scopedIds
      return
    }
    this.running = true
    let retry = false
    let retryScope: Set<string> | undefined
    const recovered = this.pendingRecoveredIds
    this.pendingRecoveredIds = new Set()
    const isOpen = (id: string) => !this.disposed && isUsageLimitChatOpen(this.deps.store, id)
    try {
      const visible = scopedIds ? null : openUsageLimitChats(this.deps.store)
      if (visible) {
        this.deps.retainShown(visible)
        const unopenedRoots = retryAttribution ? this.deps.unopenedRoots : undefined
        unopenedRoots?.tick()
      }
      if (visible || recovered.size) {
        await this.deps.cold.readUnread(visible ?? [], scopedIds ? recovered : undefined)
      }
      if (scopedIds) {
        for (const id of recovered) {
          if (!isOpen(id) || !this.deps.isSessionCachedOrLoaded(id)) {
            scopedIds.delete(id)
            if (isOpen(id) && this.deps.cold.isReady(id)) {
              excess.push(id)
            }
          }
        }
      }
      if (this.disposed) {
        return
      }
      const outcome = await this.deps.sweep(
        scopedIds ?? visible ?? [],
        scopedIds,
        !scopedIds && recovered.size ? (id) => recovered.delete(id) : undefined
      )
      retry = outcome === 'stale' && !this.rerun && (!scopedIds || !this.hasPending())
      const repeat = outcome === 'moved' || (outcome === 'stale' && retryAttribution)
      if (repeat && scopedIds) {
        if (retry) {
          retryScope = scopedIds
        } else {
          scopedIds.forEach((id) => this.pendingHoldIds.add(id))
        }
      } else if (repeat) {
        this.rerun = true
      }
    } catch (error) {
      this.deps.warn('usage-limit continue sweep failed', error)
    } finally {
      this.running = false
      if (!this.disposed) {
        if (retryScope) {
          void this.runPass(retryScope, false, excess)
        } else {
          if (!scopedIds) {
            for (const id of recovered) {
              if (isOpen(id) && this.deps.isSessionCachedOrLoaded(id)) {
                this.pendingRecoveredIds.add(id)
              }
            }
          }
          excess.forEach((id) => this.pendingRecoveredIds.add(id))
          if (this.rerun) {
            this.rerun = false
            void this.runPass(undefined, !retry)
          } else if (this.hasPending()) {
            this.runPending()
          }
        }
      }
    }
  }
}
