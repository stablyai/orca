import { AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS } from '#shared/agent-accounts/automatic-switch-providers'
import {
  switchProviderForAgent,
  isAutomaticSwitchingOn
} from '#shared/settings/automatic-account-switching'
import type { HostUsageLimitCut } from './structured-agent-session-usage-limit-chain'
import type { UsageLimitSweepDeps } from './structured-agent-session-host-background'
import type { UsageLimitColdCuts } from './structured-agent-session-usage-limit-cold-cuts'
import {
  isUsageLimitChatOpen,
  openUsageLimitChats
} from './structured-agent-session-usage-limit-disposition'

export function subscribeUsageLimitSettings(
  deps: UsageLimitSweepDeps,
  schedule: UsageLimitSweepSchedule,
  told: ReadonlySet<(id?: string) => void>,
  publish: () => Promise<void>,
  warn: (message: string, error: unknown) => void
): (() => void) | undefined {
  const auto = deps.host.usageLimitAutoContinue
  if (!auto) {
    return
  }
  const read =
    auto.limitSettings ??
    (() => ({
      automaticAccountSwitching: auto.isAutomaticAccountSwitchingOn?.(),
      nativeChatAutoContinueAfterUsageLimit: auto.isEnabled(),
      automaticAccountSwitchingByProvider: undefined
    }))
  let previous = read()
  return auto.subscribe(() => {
    const before = previous
    const next = read()
    previous = next
    const switching = isAutomaticSwitchingOn(next)
    const enabled = switching || next.nativeChatAutoContinueAfterUsageLimit === true
    const wasEnabled =
      isAutomaticSwitchingOn(before) || before.nativeChatAutoContinueAfterUsageLimit === true
    if (enabled !== wasEnabled || switching !== isAutomaticSwitchingOn(before)) {
      if (enabled !== wasEnabled) {
        told.forEach((listener) => listener())
      }
      if (!enabled || !switching) {
        void schedule.tick()
      }
      void publish().catch((error: unknown) =>
        warn('publishing usage-limit schedules failed', error)
      )
      return
    }
    if (
      !switching ||
      (before.automaticAccountSwitchingByProvider === next.automaticAccountSwitchingByProvider &&
        before.nativeChatAutoContinueAfterUsageLimit === next.nativeChatAutoContinueAfterUsageLimit)
    ) {
      return
    }
    const changed = AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS.filter(
      (p) =>
        isAutomaticSwitchingOn(before, p) !== isAutomaticSwitchingOn(next, p) ||
        (!isAutomaticSwitchingOn(next, p) &&
          before.nativeChatAutoContinueAfterUsageLimit !==
            next.nativeChatAutoContinueAfterUsageLimit)
    )
    if (changed.length) {
      for (const id of openUsageLimitChats(deps.host.store)) {
        const provider = switchProviderForAgent(deps.host.store.getRecord(id)?.provider)
        if (provider && changed.includes(provider)) {
          told.forEach((listener) => listener(id))
          schedule.wakeForHold(id)
        }
      }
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
