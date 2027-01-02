import { canonicalCooldownPayerId } from '#shared/agent-accounts/account-cooldown-codec'
import { isUnnamedAgyLogin } from '../../../antigravity/login/agy-login-key'
import {
  isSignedOutReSignInMove,
  signedOutCutFence
} from '../../../providers/accounts/automatic-switch-onward'
import {
  demandReadingShowsRoom,
  demandReadingSpentUntil,
  type AccountQuotaDemand
} from '../../../../shared/agent-accounts/next-account-in-order'
import { withoutResetWindows } from '#shared/agent-usage/rate-limits/without-reset-windows'
import { STALE_THRESHOLD_MS } from '../../../rate-limits/service/service-types'
import {
  NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS,
  type NativeChatUsageLimitCut
} from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'
import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'
import {
  agentSessionAccountHomePath,
  type AgentSessionAccountHome
} from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  atQuota,
  switchFreeIdentity,
  usageLimitContinueIdentity as identity,
  type HostUsageLimitCut,
  type SwitchReset,
  type UsageLimitHoldCut
} from './structured-agent-session-usage-limit-chain'
import {
  sameAccountHome,
  UsageLimitRelaunchedCuts,
  usageLimitCutLaunch,
  usageLimitAttributionBindingHolds,
  type UsageLimitAttributionBinding
} from './structured-agent-session-usage-limit-relaunch'
import { UsageLimitSavedAccountResets } from './structured-agent-session-usage-limit-saved-accounts'
import {
  isFreeMove,
  isMoveSchedulable,
  accountMoveSchedule,
  untrackedAccountVerdict,
  accountSwitchReset,
  accountSwitchRoom,
  cutRefForMovedCheck,
  noteAccountMove,
  type UsageLimitAccountMove
} from './structured-agent-session-usage-limit-account-cache'
import {
  accountHoldReadiness,
  accountHoldVerdict,
  recordQuotaDemand,
  type UsageLimitAccountHold
} from './structured-agent-session-usage-limit-account-verdict'
import type {
  UsageLimitAccountScope,
  UsageLimitAccountVerdict
} from './structured-agent-session-usage-limit-account-types'
type AttributionHost = Pick<
  UsageLimitContinueDeps['host'],
  'launchAccountHome' | 'usageLimitAutoContinue' | 'adapter'
> & { store: Pick<AgentSessionRecordStore, 'getRecord'> }

function savedAccountScope(
  hit: string | undefined,
  selected: string | undefined,
  cut: Pick<HostUsageLimitCut, 'resetsAt'> & SwitchReset,
  nextDemand: AccountQuotaDemand | undefined,
  read: NonNullable<AttributionHost['usageLimitAutoContinue']>['savedAntigravityUsage']
): UsageLimitAccountScope | undefined {
  if (!hit || hit !== selected || cut.resetsAt === undefined || cut.resetFromSwitch || !read) {
    return
  }
  const id = canonicalCooldownPayerId('antigravity', hit)
  return {
    scope: hit,
    nextDemand,
    savedReading: () => read(id),
    earlyReading: (cut, now) => (cut.chain === 0 && now < cut.resetsAt ? read(id) : undefined)
  }
}

export class UsageLimitAccountHolds {
  private readonly holds = new Map<string, UsageLimitAccountHold>()
  private readonly scopes = new Map<string, UsageLimitAccountScope | undefined>()
  private readonly bindings = new Map<
    string,
    UsageLimitAttributionBinding & { scheduleHeld: boolean }
  >()
  private readonly providers = new Map<string, AgentSessionRecord['provider']>()
  private readonly demands = new Map<string, AccountQuotaDemand>()
  private readonly movedSince = new Map<string, UsageLimitAccountMove>()
  private readonly savedAccounts = new UsageLimitSavedAccountResets()
  private readonly relaunched = new UsageLimitRelaunchedCuts()
  private launchHomes = new Map<string, Promise<AgentSessionAccountHome | null>>()
  private readings = new Map<string, Promise<UsageLimitAccountScope | undefined>>()
  private auto?: AttributionHost['usageLimitAutoContinue']

  constructor(
    private readonly agentHasOpenWork?: UsageLimitContinueDeps['agentHasOpenWork'],
    private isMoved?: (id: string, cut: Parameters<typeof cutRefForMovedCheck>[0]) => boolean,
    private readonly startedAt = Number.NEGATIVE_INFINITY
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
  ): Promise<boolean | undefined> {
    let childWorkActive = false
    const record = host.store.getRecord(id)
    const hit = usageLimitCutLaunch(
      record,
      signedOutCutFence(record, limited),
      (limited.signedOut ?? limited).launchAccount
    )
    const auto = host.usageLimitAutoContinue
    this.auto = auto
    const adapter = record && auto?.automaticSwitchAdapters?.get(record.provider)
    const binding = {
      witness: record ? auto?.accountWitness?.(record.provider) : undefined,
      launchFence: record?.launchedAccount?.fence,
      runtimeFence: record?.lease?.runtimeFence
    }
    let scope: UsageLimitAccountScope | undefined
    let selected: string | undefined
    let movedTo: AgentSessionAccountHome | null = null
    let savedMove: ReturnType<UsageLimitSavedAccountResets['move']> = null
    let relaunchedOn: AgentSessionAccountHome | null = null
    const hitAccountId =
      record && hit.accountId !== undefined
        ? (auto?.normalizeHitAccountId?.(record.provider, hit.accountId) ?? hit.accountId)
        : hit.accountId
    const group = this.savedAccounts.groupFor(id, record)
    const quota = atQuota(limited)
    const attributable = limited.signedOut || hit.route === 'managed' || hit.route === 'system'
    if (record && quota && attributable && !isUnnamedAgyLogin(record.provider, hitAccountId)) {
      const resetsAt = limited.signedOut ? limited.signedOut.resetsAt : limited.resetsAt
      const at = limited.signedOut?.at ?? limited.turnEndedAt
      this.savedAccounts.note(record.provider, hitAccountId, resetsAt, group, now, at)
    }
    try {
      // WSL readings never reach this host, so a WSL launch keeps the cut's own reset.
      if (record && record.location.wslDistro === null) {
        // Off WSL a launch home follows only the provider's selection, never the chat.
        const target = JSON.stringify([binding.witness, record.provider])
        const launch =
          this.launchHomes.get(target) ??
          Promise.resolve(host.launchAccountHome?.(record)).then((h) => h ?? null)
        this.launchHomes.set(target, launch)
        let home = (await launch) ?? record.accountHome
        movedTo = hit.home && !sameAccountHome(home, hit.home) ? home : null
        // In the same home, the selected account or sign-in method may differ from the cut's.
        const hitAccount =
          hitAccountId ??
          (hit.relaunched
            ? undefined
            : auto?.legacyHitAccountId?.(record, hit.home ?? record.accountHome))
        selected = auto?.launchAccountId?.(record)
        const hold = record.provider === 'antigravity' ? adapter?.targetHold : undefined
        savedMove = movedTo
          ? null
          : this.savedAccounts.move(record.provider, hitAccount, selected, now, group, hold)
        const payer = hit.route === 'system' ? null : hitAccountId
        const renewed = !movedTo && !limited.signedOut && adapter?.isRenewed?.(payer, limited, now)
        savedMove ??= renewed ? { account: payer ?? '', renewed } : null
        movedTo =
          savedMove || (!movedTo && isSignedOutReSignInMove(host, id, binding.launchFence, limited))
            ? home
            : movedTo
        if (movedTo && !savedMove?.renewed && (await this.cutAgentHasOpenWork(id, limited))) {
          childWorkActive = true
          home = hit.home ?? home
          movedTo = null
          savedMove = null
        }
        // A saved-account move off a relaunched cut already names its new destination.
        relaunchedOn = hit.relaunched && !savedMove ? home : null
        const path = agentSessionAccountHomePath(home)
        if (auto?.accountUsage && home && path) {
          const key = JSON.stringify([binding.witness, record.provider, path])
          const reading = this.readings.get(key) ?? auto.accountUsage(record.provider, home)
          this.readings.set(key, reading)
          scope = await reading
        }
        if (record.provider === 'antigravity' && !movedTo && quota && attributable) {
          scope = savedAccountScope(
            hitAccountId,
            selected,
            limited,
            recordQuotaDemand(record),
            auto?.savedAntigravityUsage
          )
        }
      }
    } catch {
      // No attributable account this pass: the cut's own reset and any hold already seen decide.
    }
    if (record && !this.bindingHolds(id, host, binding)) {
      return
    }
    this.scopes.set(id, scope)
    this.bindings.set(id, {
      ...binding,
      scheduleHeld: childWorkActive && host.adapter?.usageLimitWork?.(id)?.schedule === true
    })
    const demand = record ? recordQuotaDemand(record, group) : undefined
    if (record) {
      this.providers.set(id, record.provider)
    }
    if (demand) {
      this.demands.set(id, demand)
    }
    const cut = switchFreeIdentity(limited)
    noteAccountMove(this.movedSince, id, {
      cut,
      to: movedTo,
      now:
        this.staleAfterRestart(limited, record?.provider) ??
        Math.max(now, limited.turnEndedAt ?? now),
      savedMove,
      selected,
      group: demand ?? group,
      targetHold: scope?.nonSubscription ? undefined : adapter?.targetHold,
      label: (account) => (record ? auto?.accountLabel?.(record.provider, account) : undefined)
    })
    this.relaunched.note(id, cut, relaunchedOn, hit.launchFence, now, limited.turnEndedAt)
    return childWorkActive
  }

  attributionBinding = (id: string) => this.bindings.get(id)
  movesAccount = (id: string, cut: HostUsageLimitCut) =>
    this.isSwitchedMove(id, cut) && !this.movedSince.get(id)?.renewed
  spentHost = (id: string, cut: HostUsageLimitCut, now: number) => {
    const move = this.movedSince.get(id)
    return (
      !cut.signedOut &&
      !cut.switchOnly &&
      this.movesAccount(id, cut) &&
      move?.targetHold?.(now) !== undefined
    )
  }
  moveBlocked = async (id: string, cut: HostUsageLimitCut) =>
    this.movesAccount(id, cut) && (await this.cutAgentHasOpenWork(id, cut))
  private cutAgentHasOpenWork = async (
    id: string,
    cut: Pick<HostUsageLimitCut, 'signedOut' | 'switchOnly' | 'fence'>
  ) => {
    const fence = cut.signedOut?.fence ?? cut.fence
    return (
      fence !== undefined &&
      (await this.agentHasOpenWork?.(id, fence, atQuota(cut)).catch(() => true)) === true
    )
  }
  bindingHolds(id: string, host: AttributionHost, binding?: UsageLimitAttributionBinding) {
    const holds = usageLimitAttributionBindingHolds(id, host, binding)
    if (!holds) {
      this.scopes.delete(id)
      this.bindings.delete(id)
      this.relaunched.forget(id)
    }
    return holds
  }
  staleAfterRestart(
    cut: Pick<HostUsageLimitCut, 'resetsAt' | 'turnEndedAt' | 'signedOut'>,
    provider?: AgentSessionRecord['provider']
  ): number | undefined {
    if (cut.resetsAt !== undefined || cut.signedOut?.resetsAt !== undefined) {
      return undefined
    }
    const endedAt = Math.max(cut.turnEndedAt ?? 0, cut.signedOut?.at ?? 0)
    const manual = provider ? (this.auto?.manualSwitchAt?.(provider) ?? 0) : 0
    return endedAt > 0 &&
      manual < this.startedAt &&
      this.startedAt - endedAt > NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS
      ? endedAt
      : undefined
  }
  private caches(): Map<string, unknown>[] {
    const { holds, scopes, bindings, providers, demands, movedSince } = this
    return [holds, scopes, bindings, providers, demands, movedSince]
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
  isSwitchedMove = (
    id: string,
    cut: Pick<HostUsageLimitCut, 'turnItemId' | 'resetsAt'> & SwitchReset
  ) => this.movedSince.get(id)?.cut === switchFreeIdentity(cut)
  withSwitchReset = <T extends NativeChatUsageLimitCut & { switchOnly?: true }>(
    id: string,
    cut: T
  ) => accountSwitchReset(id, cut, this.movedSince, this.relaunched)
  askForRelaunchRoom = (id: string, cut: NativeChatUsageLimitCut & SwitchReset, now = Date.now()) =>
    accountSwitchRoom(id, cut, this.providers, this.scopes, this.relaunched, now, this.demands)
  verdict(id: string, limited: UsageLimitHoldCut, now: number): UsageLimitAccountVerdict {
    const { cut, movedCut, blocked, outOfQuota } = accountMoveSchedule(
      this.movedSince.get(id),
      limited,
      now
    )
    let [scope, hold] = [this.scopes.get(id), this.holds.get(id)]
    const provider = this.providers.get(id)
    const after = provider && this.auto?.automaticSwitchAdapters?.get(provider)?.after()
    const relaunchedCut = this.relaunched.at(id, switchFreeIdentity(limited)) !== undefined
    const awaitingRoom = limited.resetFromSwitch === true && relaunchedCut
    if (!hold && !scope) {
      return untrackedAccountVerdict(cut.resetsAt, blocked === null, awaitingRoom, outOfQuota)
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
      overdueFrom: Math.max(limited.resetsAt, cut.resetsAt),
      awaitingRoom,
      relaunched: relaunchedCut,
      // Infinity while automatic switching is off, when a refusal can move nothing.
      unnamedAfter: after && Number.isFinite(after) ? after : 0,
      scope,
      hold,
      demand: this.demands.get(id),
      now,
      roomAt: (account, reading, demand) =>
        this.relaunched.roomAt(id, switchFreeIdentity(limited), account, reading, now, demand)
    })
    return {
      ...verdict,
      ...outOfQuota,
      unknownReset: verdict.unknownReset || blocked === null,
      resetsAt: Math.max(blocked ?? 0, verdict.resetsAt)
    }
  }

  /** The account's reading is recent and shows no room. */
  readsSpent(id: string, now: number): boolean {
    const scope = this.scopes.get(id)
    const reading = scope?.account?.read() ?? scope?.savedReading?.()
    const demand = scope?.nextDemand ?? this.demands.get(id)
    return (
      !!reading &&
      demand?.scope !== 'unknown' &&
      now - reading.updatedAt <= STALE_THRESHOLD_MS &&
      demandReadingSpentUntil(withoutResetWindows(reading, now), demand) !== undefined
    )
  }

  /** The account's reading is recent and shows room. */
  readsRoom(id: string, now: number): boolean {
    const reading = this.scopes.get(id)?.account?.read()
    return (
      !!reading &&
      now - reading.updatedAt <= STALE_THRESHOLD_MS &&
      demandReadingShowsRoom(reading, this.demands.get(id), now)
    )
  }

  /** The account the chat moved to, when it is spent or its usage can't be read. */
  movedWithoutRoom(id: string, cut: HostUsageLimitCut, now: number) {
    const move = this.movesAccount(id, cut) ? this.movedSince.get(id) : undefined
    const provider = this.providers.get(id)
    const scope = this.scopes.get(id)
    if (
      !move ||
      !provider ||
      scope?.nonSubscription ||
      scope?.account?.read()?.usageMetadata?.apiKeyBilling === true
    ) {
      return undefined
    }
    // `limitedUntil` is another chat's refusal on the same saved account.
    const spent =
      (move.limitedUntil ?? 0) > now ||
      move.targetHold?.(now) !== undefined ||
      this.readsSpent(id, now)
    if (spent) {
      move.roomSeen = false
    } else if (move.roomSeen || this.readsRoom(id, now)) {
      move.roomSeen = true
      return undefined
    }
    const picked =
      provider === 'antigravity' && !spent
        ? this.auto?.pickedAccount?.(provider, move.account, this.demands.get(id), now)
        : undefined
    if (picked?.room) {
      move.roomSeen = true
      return undefined
    }
    const saved = move.account ? this.auto?.accountLabel?.(provider, move.account) : undefined
    return {
      label:
        saved?.label ??
        (picked ?? this.auto?.pickedAccount?.(provider, move.account, this.demands.get(id), now))
          ?.label,
      method: saved?.method,
      spent: move.roomSeen === false
    }
  }

  schedulable = (
    id: string,
    cut: NativeChatUsageLimitCut & SwitchReset,
    now: number
  ): cut is NativeChatUsageLimitCut & { resetsAt: number; turnEndedAt: number } =>
    isMoveSchedulable(cut, now, this.movedSince.get(id), (l) => this.verdict(id, l, now))

  movedAndDue(id: string, read: HostUsageLimitCut, now: number): boolean {
    const cut = this.withSwitchReset(id, read)
    const hold =
      isFreeMove(this.movedSince.get(id), cut) && this.schedulable(id, cut, now)
        ? this.verdict(id, cut, now)
        : null
    return Boolean(hold && !hold.unknownReset && !hold.awaitingRoom && hold.resetsAt <= now)
  }

  readiness(
    id: string,
    cut: UsageLimitHoldCut & Pick<HostUsageLimitCut, 'signedOut'>,
    now: number,
    sweep?: { retryAt: number }
  ) {
    // A deferred account move still replaces the agent if the reset sends first.
    if (this.bindings.get(id)?.scheduleHeld) {
      return 'queue_or_busy'
    }
    return accountHoldReadiness({
      hold: this.verdict(id, cut, now),
      record: this.holds.get(id),
      scope: this.scopes.get(id),
      now,
      sweep,
      movedFree:
        this.isMoved?.(id, cutRefForMovedCheck(cut)) === true &&
        isFreeMove(this.movedSince.get(id), cut)
    })
  }
  ready = (...args: Parameters<UsageLimitAccountHolds['readiness']>) =>
    this.readiness(...args) === 'ready'
}
