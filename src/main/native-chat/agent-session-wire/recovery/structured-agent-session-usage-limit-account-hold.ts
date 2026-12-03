import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { NativeChatUsageLimitCut } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'
import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'
import {
  agentSessionAccountHomePath,
  type AgentSessionAccountHome
} from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  switchFreeIdentity,
  usageLimitContinueIdentity as identity,
  type HostUsageLimitCut,
  type SwitchReset
} from './structured-agent-session-usage-limit-chain'
import {
  sameAccountHome,
  UsageLimitRelaunchedCuts,
  usageLimitCutLaunch,
  usageLimitAttributionBindingHolds,
  type UsageLimitAttributionBinding
} from './structured-agent-session-usage-limit-relaunch'
import { isAccountHoldSchedulable } from './structured-agent-session-usage-limit-account-schedule'
import {
  UsageLimitSavedAccountResets,
  type BlockedSavedAccount,
  type UsageLimitSavedAccountMove
} from './structured-agent-session-usage-limit-saved-accounts'
import {
  accountSwitchReset,
  accountSwitchRoom,
  noteAccountMove,
  type UsageLimitAccountMove
} from './structured-agent-session-usage-limit-account-cache'
import {
  accountHoldVerdict,
  type UsageLimitAccountHold
} from './structured-agent-session-usage-limit-account-verdict'
import type {
  UsageLimitAccountScope,
  UsageLimitAccountVerdict
} from './structured-agent-session-usage-limit-account-types'
export type {
  UsageLimitAccountScope,
  UsageLimitAccountUsage,
  UsageLimitAccountVerdict
} from './structured-agent-session-usage-limit-account-types'
type AttributionHost = Pick<
  StructuredAgentSessionHostDeps,
  'launchAccountHome' | 'usageLimitAutoContinue'
> & { store: Pick<AgentSessionRecordStore, 'getRecord'> }

const GRACE_MS = 15_000
const UNKNOWN_RESET_ASK_MS = 10 * 60_000

export class UsageLimitAccountHolds {
  private readonly holds = new Map<string, UsageLimitAccountHold>()
  private readonly scopes = new Map<string, UsageLimitAccountScope | undefined>()
  private readonly bindings = new Map<string, UsageLimitAttributionBinding>()
  private readonly providers = new Map<string, string>()
  private readonly movedSince = new Map<string, UsageLimitAccountMove>()
  private readonly savedAccounts = new UsageLimitSavedAccountResets()
  private readonly relaunched = new UsageLimitRelaunchedCuts()
  private launchHomes = new Map<string, Promise<AgentSessionAccountHome | null>>()
  private readings = new Map<string, Promise<UsageLimitAccountScope | undefined>>()

  constructor(private readonly agentHasOpenWork?: UsageLimitContinueDeps['agentHasOpenWork']) {}

  beginPass(now = Date.now()): void {
    this.launchHomes = new Map()
    this.readings = new Map()
    this.relaunched.beginPass(now)
  }

  /** Re-attributed each pass: the account a chat continues on follows the host's selection. The
   *  account the cut hit is the one its turn's runtime launched under, when the record still names
   *  that launch. */
  async attribute(
    id: string,
    host: AttributionHost,
    limited: Pick<HostUsageLimitCut, 'turnItemId' | 'resetsAt' | 'turnEndedAt' | 'fence'> &
      SwitchReset,
    now = Date.now()
  ): Promise<void> {
    const record = host.store.getRecord(id)
    const cutLaunch = usageLimitCutLaunch(record?.launchedAccount, limited.fence)
    const hit = { cut: switchFreeIdentity(limited), ...cutLaunch }
    const auto = host.usageLimitAutoContinue
    const read = auto?.accountUsage
    const binding = {
      witness: record ? auto?.accountWitness?.(record.provider) : undefined,
      launchFence: record?.launchedAccount?.fence,
      runtimeFence: record?.lease?.runtimeFence
    }
    let scope: UsageLimitAccountScope | undefined,
      movedTo: AgentSessionAccountHome | null = null,
      savedMove: UsageLimitSavedAccountMove | null = null,
      relaunchedOn: AgentSessionAccountHome | null = null,
      blockedSavedAccount: BlockedSavedAccount | null = null
    const normalizedHitAccountId =
      record && hit.accountId !== undefined
        ? (auto?.normalizeHitAccountId?.(record.provider, hit.accountId) ?? hit.accountId)
        : hit.accountId
    if (record) {
      this.savedAccounts.note(record.provider, normalizedHitAccountId, limited.resetsAt)
    }
    try {
      // WSL readings never reach this host, so a WSL launch keeps the cut's own reset.
      if (record && record.location.wslDistro === null) {
        // Off WSL a launch home follows only the provider's selection, never the chat.
        const target = JSON.stringify([binding.witness, record.provider])
        const launch =
          this.launchHomes.get(target) ??
          (async () => (await host.launchAccountHome?.(record)) ?? null)()
        this.launchHomes.set(target, launch)
        let home = (await launch) ?? record.accountHome
        const hitAccount =
          normalizedHitAccountId ??
          (hit.relaunched
            ? undefined
            : auto?.legacyHitAccountId?.(record, hit.home ?? record.accountHome))
        ;({
          home,
          movedTo,
          savedMove,
          blocked: blockedSavedAccount
        } = await this.savedAccounts.resolveHostMove({
          provider: record.provider,
          home,
          hitHome: hit.home,
          movedHome: hit.home && !sameAccountHome(home, hit.home) ? home : null,
          hitAccount,
          selectedAccount: auto?.launchAccountId?.(record),
          now,
          hasOpenWork: () => this.cutAgentHasOpenWork(id, limited.fence)
        }))
        relaunchedOn = hit.relaunched ? home : null
        const path = agentSessionAccountHomePath(home)
        if (read && home && path) {
          const key = JSON.stringify([binding.witness, record.provider, path])
          const reading = this.readings.get(key) ?? read(record.provider, home)
          this.readings.set(key, reading)
          scope = await reading
        }
      }
    } catch {
      // No attributable account this pass: the cut's own reset and any hold already seen decide.
    }
    if (record && !this.bindingHolds(id, host, binding)) {
      return
    }
    this.scopes.set(id, scope)
    this.bindings.set(id, binding)
    if (record) {
      this.providers.set(id, record.provider)
    }
    noteAccountMove(
      this.movedSince,
      id,
      movedTo
        ? { cut: hit.cut, to: movedTo, at: savedMove?.limitedUntil ?? now, ...savedMove }
        : null,
      () =>
        record && savedMove?.limitedUntil !== undefined
          ? (auto?.accountLabel?.(record.provider, savedMove.account) ?? '')
          : undefined
    )
    this.savedAccounts.noteBlocked(id, hit.cut, blockedSavedAccount)
    this.relaunched.note(id, hit.cut, relaunchedOn, hit.launchFence, now, limited.turnEndedAt)
  }

  /** What the chat's attribution was computed under; a send binds to this. */
  attributionBinding(id: string): UsageLimitAttributionBinding | undefined {
    return this.bindings.get(id)
  }

  /** Asked again before an early send: the agent may have taken on work since the pass. */
  async moveBlocked(id: string, cut: HostUsageLimitCut): Promise<boolean> {
    return (
      this.movedSince.get(id)?.cut === switchFreeIdentity(cut) &&
      (await this.cutAgentHasOpenWork(id, cut.fence))
    )
  }

  /** Work that cannot be read counts as open. */
  private async cutAgentHasOpenWork(id: string, fence: number | undefined): Promise<boolean> {
    return (
      fence !== undefined && (await this.agentHasOpenWork?.(id, fence).catch(() => true)) === true
    )
  }

  bindingHolds(
    id: string,
    host: AttributionHost,
    binding: UsageLimitAttributionBinding | undefined
  ): boolean {
    const holds = usageLimitAttributionBindingHolds(id, host, binding)
    if (!holds) {
      this.scopes.delete(id)
      this.bindings.delete(id)
      this.relaunched.forget(id)
    }
    return holds
  }

  retain(shown: ReadonlySet<string>): void {
    for (const cache of [this.holds, this.scopes, this.bindings, this.providers, this.movedSince]) {
      for (const id of cache.keys()) {
        if (!shown.has(id)) {
          cache.delete(id)
        }
      }
    }
    this.savedAccounts.retain(shown)
    this.relaunched.retain(shown)
  }

  clear(): void {
    for (const cache of [this.holds, this.scopes, this.bindings, this.providers, this.movedSince]) {
      cache.clear()
    }
    this.savedAccounts.clear()
    this.relaunched.clear()
    this.beginPass()
  }

  blockedSavedAccount = (
    id: string,
    cut: Pick<HostUsageLimitCut, 'turnItemId' | 'resetsAt' | 'turnEndedAt'> & SwitchReset
  ): BlockedSavedAccount | null => this.savedAccounts.blocked(id, switchFreeIdentity(cut))

  limitedAccountIds = (provider: AgentSessionRecord['provider'], now: number): Set<string> =>
    this.savedAccounts.limitedAccountIds(provider, now)

  withSwitchReset<T extends NativeChatUsageLimitCut>(id: string, cut: T): T & SwitchReset {
    return accountSwitchReset(id, cut, this.movedSince, this.relaunched)
  }

  askForRelaunchRoom = (
    id: string,
    cut: NativeChatUsageLimitCut & SwitchReset,
    now = Date.now()
  ): void => accountSwitchRoom(id, cut, this.providers, this.scopes, this.relaunched, now)
  verdict(
    id: string,
    limited: { turnItemId: string; resetsAt: number; turnEndedAt?: number } & SwitchReset,
    now: number
  ): UsageLimitAccountVerdict {
    const moved = this.movedSince.get(id),
      movedCut = moved?.cut === switchFreeIdentity(limited)
    const limitedAccount = movedCut ? moved.label : undefined
    const cut = movedCut
      ? {
          ...limited,
          resetsAt: moved.limitedUntil ?? Math.min(limited.resetsAt, moved.at)
        }
      : limited
    let [scope, hold] = [this.scopes.get(id), this.holds.get(id)]
    const relaunchedCut = this.relaunched.at(id, switchFreeIdentity(limited)) !== undefined
    const awaitingRoom = limited.resetFromSwitch === true && relaunchedCut
    const outOfQuota =
      limitedAccount !== undefined && moved?.limitedUntil !== undefined ? { limitedAccount } : {}
    if (!hold && !scope) {
      return {
        resetsAt: cut.resetsAt,
        unknownReset: false,
        awaitingReading: false,
        awaitingRoom,
        releasedByRoom: false,
        ...outOfQuota
      }
    }
    if (
      hold?.cut !== identity(cut) ||
      (scope && hold.scope !== scope.scope) ||
      (scope?.account && hold.account !== undefined && hold.account !== scope.account.key)
    ) {
      hold = { cut: identity(cut), ...(scope ? { scope: scope.scope } : {}) }
      this.holds.set(id, hold)
    }
    hold.account = scope?.account?.key ?? hold.account
    const verdict = accountHoldVerdict({
      cut,
      movedCut,
      awaitingRoom,
      relaunched: relaunchedCut,
      scope,
      hold,
      now,
      roomAt: (account, reading) =>
        this.relaunched.roomAt(id, switchFreeIdentity(limited), account, reading, now)
    })
    return { ...verdict, ...outOfQuota }
  }

  schedulable(
    id: string,
    cut: NativeChatUsageLimitCut & SwitchReset,
    now: number
  ): cut is NativeChatUsageLimitCut & { resetsAt: number; turnEndedAt: number } {
    return isAccountHoldSchedulable(cut, now, (limited) => this.verdict(id, limited, now))
  }

  ready(
    id: string,
    cut: { turnItemId: string; resetsAt: number; turnEndedAt?: number } & SwitchReset,
    now: number,
    notBefore = 0
  ): boolean {
    const hold = this.verdict(id, cut, now)
    const [record, scope] = [this.holds.get(id), this.scopes.get(id)]
    if (hold.awaitingRoom) {
      return false
    }
    if (hold.unknownReset) {
      // The poller may be idle (unfocused, no viewer), and only a reading with room ends this.
      scope?.account?.refresh(UNKNOWN_RESET_ASK_MS)
      return false
    }
    if (now < Math.max(hold.resetsAt + (hold.releasedByRoom ? 0 : GRACE_MS), notBefore)) {
      return false
    }
    const refresh = scope?.account?.refresh ?? scope?.bootstrap
    if (hold.awaitingReading && record && refresh && record.refreshedFor !== hold.resetsAt) {
      if (refresh()) {
        record.refreshedFor = hold.resetsAt
      }
    }
    return !hold.awaitingReading
  }
}
