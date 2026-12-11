import {
  isSignedOutReSignInMove,
  signedOutCutFence
} from '../../../providers/accounts/automatic-switch-onward'
import { claudeChatPin } from '../../../claude-accounts/profiles/routing/claude-account-pins'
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
  isAccountHoldReady,
  type UsageLimitAccountHold
} from './structured-agent-session-usage-limit-account-verdict'
import type {
  UsageLimitAccountScope,
  UsageLimitAccountUsage,
  UsageLimitAccountVerdict
} from './structured-agent-session-usage-limit-account-types'
export type { UsageLimitAccountScope, UsageLimitAccountUsage, UsageLimitAccountVerdict }
type AttributionHost = Pick<
  StructuredAgentSessionHostDeps,
  'launchAccountHome' | 'usageLimitAutoContinue'
> & { store: Pick<AgentSessionRecordStore, 'getRecord'> }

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

  constructor(
    private readonly agentHasOpenWork?: UsageLimitContinueDeps['agentHasOpenWork'],
    private isMoved?: (id: string, cut: { turnItemId: string; resetsAt?: number }) => boolean
  ) {}

  beginPass(now = Date.now()): void {
    this.launchHomes = new Map()
    this.readings = new Map()
    this.savedAccounts.pruneExpired(now)
    this.relaunched.beginPass(now)
  }

  /** Re-attributed each pass: the account a chat continues on follows the host's selection. The
   *  account the cut hit is the one its turn's runtime launched under, when the record still names
   *  that launch. */
  async attribute(
    id: string,
    host: AttributionHost,
    limited: Omit<HostUsageLimitCut, 'chain'> & SwitchReset,
    now = Date.now()
  ): Promise<void> {
    const record = host.store.getRecord(id)
    const cutLaunch = usageLimitCutLaunch(
      record?.launchedAccount,
      signedOutCutFence(record?.launchedAccount?.fence, limited)
    )
    const hit = { cut: switchFreeIdentity(limited), ...cutLaunch }
    const auto = host.usageLimitAutoContinue
    const binding = {
      witness: record ? auto?.accountWitness?.(record.provider) : undefined,
      launchFence: record?.launchedAccount?.fence,
      runtimeFence: record?.lease?.runtimeFence,
      pin: claudeChatPin(record)
    }
    let scope: UsageLimitAccountScope | undefined
    let movedTo: AgentSessionAccountHome | null = null
    let savedMove: UsageLimitSavedAccountMove | null = null
    let relaunchedOn: AgentSessionAccountHome | null = null
    const normalizedHitAccountId =
      record && hit.accountId !== undefined
        ? (auto?.normalizeHitAccountId?.(record.provider, hit.accountId) ?? hit.accountId)
        : hit.accountId
    const savedGroup = this.savedAccounts.groupFor(id, record)
    if (record && !limited.signedOut) {
      this.savedAccounts.note(
        record.provider,
        normalizedHitAccountId,
        limited.resetsAt,
        savedGroup,
        now
      )
    }
    try {
      // WSL readings never reach this host, so a WSL launch keeps the cut's own reset.
      if (record && record.location.wslDistro === null) {
        // Off WSL a launch home follows the provider's selection, or a bot's pinned account.
        const target = JSON.stringify([binding.witness, record.provider, binding.pin])
        const launch =
          this.launchHomes.get(target) ??
          Promise.resolve(host.launchAccountHome?.(record)).then((h) => h ?? null)
        this.launchHomes.set(target, launch)
        let home = (await launch) ?? record.accountHome
        movedTo = hit.home && !sameAccountHome(home, hit.home) ? home : null
        // In the same home, the selected account or sign-in method may differ from the cut's.
        const hitAccount =
          normalizedHitAccountId ??
          (hit.relaunched
            ? undefined
            : auto?.legacyHitAccountId?.(record, hit.home ?? record.accountHome))
        savedMove =
          !movedTo && (hit.home || hitAccount !== undefined)
            ? this.savedAccounts.move(
                record.provider,
                hitAccount,
                auto?.launchAccountId?.(record),
                now,
                savedGroup
              )
            : null
        movedTo =
          savedMove ||
          (!movedTo && isSignedOutReSignInMove(host, id, record.launchedAccount?.fence, limited))
            ? home
            : movedTo
        // The agent that hit the limit keeps its account while its work is open: no send replaces it.
        if (movedTo && (await this.cutAgentHasOpenWork(id, limited.fence))) {
          home = hit.home ?? home
          movedTo = null
          savedMove = null
        }
        relaunchedOn = hit.relaunched ? home : null
        const path = agentSessionAccountHomePath(home)
        if (auto?.accountUsage && home && path) {
          const key = JSON.stringify([binding.witness, record.provider, path])
          const reading = this.readings.get(key) ?? auto.accountUsage(record.provider, home)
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
    if (this.bindings.has(id) && this.bindings.get(id)?.pin !== binding.pin) {
      // Pinned to another bot account since the last pass: the old move and hold go too.
      this.bindingHolds(id, host, this.bindings.get(id))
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
          ? (auto?.accountLabel?.(record.provider, savedMove.account) ?? { label: '' })
          : undefined
    )
    this.relaunched.note(id, hit.cut, relaunchedOn, hit.launchFence, now, limited.turnEndedAt)
  }

  /** What the chat's attribution was computed under; a send binds to this. */
  attributionBinding = (id: string): UsageLimitAttributionBinding | undefined =>
    this.bindings.get(id)

  /** Asked again before an early send: the agent may have taken on work since the pass. */
  moveBlocked = async (id: string, cut: HostUsageLimitCut): Promise<boolean> =>
    this.movedSince.get(id)?.cut === switchFreeIdentity(cut) &&
    (await this.cutAgentHasOpenWork(id, cut.fence))

  /** Work that cannot be read counts as open. */
  private cutAgentHasOpenWork = async (id: string, fence: number | undefined): Promise<boolean> =>
    fence !== undefined && (await this.agentHasOpenWork?.(id, fence).catch(() => true)) === true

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
      // A new pin reads another account: the old account's move and hold no longer apply.
      if (binding && claudeChatPin(host.store.getRecord(id)) !== binding.pin) {
        this.movedSince.delete(id)
        this.holds.delete(id)
      }
    }
    return holds
  }

  private caches(): Map<string, unknown>[] {
    return [this.holds, this.scopes, this.bindings, this.providers, this.movedSince]
  }

  retain(shown: ReadonlySet<string>): void {
    this.caches().forEach((c) => [...c.keys()].forEach((id) => !shown.has(id) && c.delete(id)))
    this.savedAccounts.retain(shown)
    this.relaunched.retain(shown)
  }

  clear(): void {
    this.caches().forEach((c) => c.clear())
    this.savedAccounts.clear()
    this.relaunched.clear()
    this.beginPass()
  }

  withSwitchReset = <T extends NativeChatUsageLimitCut>(id: string, cut: T): T & SwitchReset =>
    accountSwitchReset(id, cut, this.movedSince, this.relaunched)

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
    const moved = this.movedSince.get(id)
    const movedCut = moved?.cut === switchFreeIdentity(limited)
    const cut = movedCut
      ? { ...limited, resetsAt: moved.limitedUntil ?? Math.min(limited.resetsAt, moved.at) }
      : limited
    let [scope, hold] = [this.scopes.get(id), this.holds.get(id)]
    const relaunchedCut = this.relaunched.at(id, switchFreeIdentity(limited)) !== undefined
    const awaitingRoom = limited.resetFromSwitch === true && relaunchedCut
    const outOfQuota =
      movedCut && moved.label !== undefined && moved.limitedUntil !== undefined
        ? { limitedAccount: moved.label, limitedAccountMethod: moved.method }
        : {}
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

  schedulable = (
    id: string,
    cut: NativeChatUsageLimitCut & SwitchReset,
    now: number
  ): cut is NativeChatUsageLimitCut & { resetsAt: number; turnEndedAt: number } =>
    isAccountHoldSchedulable(cut, now, (limited) => this.verdict(id, limited, now))

  ready(
    id: string,
    cut: { turnItemId: string; resetsAt: number; turnEndedAt?: number } & SwitchReset,
    now: number,
    notBefore = 0
  ): boolean {
    const moved = this.movedSince.get(id)
    const movedFree =
      this.isMoved?.(id, cut.resetFromSwitch ? { turnItemId: cut.turnItemId } : cut) === true &&
      moved?.cut === switchFreeIdentity(cut) &&
      moved.limitedUntil === undefined
    return isAccountHoldReady({
      hold: this.verdict(id, cut, now),
      record: this.holds.get(id),
      scope: this.scopes.get(id),
      now,
      notBefore,
      movedFree
    })
  }
}
