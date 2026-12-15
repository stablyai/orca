import { quotaHomeResolver } from '../../../providers/accounts/automatic-switch-quota'
import { signedOutCutFence } from '../../../providers/accounts/automatic-switch-onward'
import type { NativeChatUsageLimitCut } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'
import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  switchFreeIdentity,
  usageLimitContinueIdentity as identity,
  type HostUsageLimitCut,
  type SwitchReset
} from './structured-agent-session-usage-limit-chain'
import {
  UsageLimitRelaunchedCuts,
  usageLimitCutLaunch,
  usageLimitAttributionBindingHolds,
  type UsageLimitAttributionBinding
} from './structured-agent-session-usage-limit-relaunch'
import {
  isAccountHoldSchedulable,
  RecoveredQuotaResets,
  selectionAuthorized,
  withMovedCutReset
} from './structured-agent-session-usage-limit-account-schedule'
import {
  UsageLimitSavedAccountResets,
  type UsageLimitSavedAccountMove
} from './structured-agent-session-usage-limit-saved-accounts'
import {
  accountSwitchReset,
  accountSwitchRoom,
  recordAccountSelection,
  effectiveAccountReset,
  resolveAttributedMove,
  type UsageLimitAccountSelection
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
  readonly recovered = new RecoveredQuotaResets()
  private resolveHome = quotaHomeResolver()
  private readonly holds = new Map<string, UsageLimitAccountHold>()
  private readonly scopes = new Map<string, UsageLimitAccountScope | undefined>()
  private readonly bindings = new Map<string, UsageLimitAttributionBinding>()
  private readonly providers = new Map<string, string>()
  private readonly selections = new Map<string, UsageLimitAccountSelection>()
  private readonly usableMoves = new Map<string, { cut: string; label: string | null }>()
  private readonly manualWakes = new Set<string>()
  private readonly savedAccounts = new UsageLimitSavedAccountResets()
  private readonly relaunched = new UsageLimitRelaunchedCuts()
  private launchHomes = new Map<string, Promise<AgentSessionAccountHome | null>>()
  private readings = new Map<string, Promise<UsageLimitAccountScope | undefined>>()

  constructor(
    private readonly agentHasOpenWork?: UsageLimitContinueDeps['agentHasOpenWork'],
    private isMoved?: (id: string, cut: { turnItemId: string; resetsAt?: number }) => boolean
  ) {}

  beginPass(now = Date.now()): void {
    ;[this.launchHomes, this.readings] = [new Map(), new Map()]
    this.resolveHome = quotaHomeResolver()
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
  ): Promise<boolean> {
    const record = host.store.getRecord(id)
    const cutLaunch = usageLimitCutLaunch(
      record?.launchedAccount,
      signedOutCutFence(record?.launchedAccount?.fence, limited),
      limited.signedOut ? undefined : limited.launchAccount
    )
    const hit = { cut: switchFreeIdentity(limited), ...cutLaunch }
    const auto = host.usageLimitAutoContinue
    const binding = {
      witness: record ? auto?.accountWitness?.(record.provider) : undefined,
      launchFence: record?.launchedAccount?.fence,
      runtimeFence: record?.lease?.runtimeFence
    }
    let scope: UsageLimitAccountScope | undefined
    let movedTo: AgentSessionAccountHome | null = null
    let savedMove: UsageLimitSavedAccountMove | null = null
    let usableMove: { cut: string; label: string | null } | null = null
    let relaunchedOn: AgentSessionAccountHome | null = null
    const saved = this.savedAccounts.noteLaunch(id, record, auto, limited, hit, now)
    try {
      // WSL readings never reach this host, so a WSL launch keeps the cut's own reset.
      if (record && record.location.wslDistro === null) {
        // Off WSL a launch home follows only the provider's selection, never the chat.
        const target = JSON.stringify([binding.witness, record.provider])
        const launch =
          this.launchHomes.get(target) ??
          Promise.resolve(host.launchAccountHome?.(record)).then((h) => h ?? null)
        this.launchHomes.set(target, launch)
        const resolved = await resolveAttributedMove({
          id,
          record,
          host,
          limited,
          hit,
          ...saved,
          home: (await launch) ?? record.accountHome,
          savedAccounts: this.savedAccounts,
          hasOpenWork: (fence) => this.cutAgentHasOpenWork(id, fence),
          resolveHome: this.resolveHome(target),
          readings: this.readings,
          witness: binding.witness,
          now
        })
        ;({ movedTo, savedMove, usableMove, scope } = resolved)
        relaunchedOn = hit.relaunched && !movedTo ? resolved.home : null
      }
    } catch {
      // No attributable account this pass: the cut's own reset and any hold already seen decide.
    }
    if (record && !this.bindingHolds(id, host, binding)) {
      return false
    }
    this.scopes.set(id, scope)
    this.bindings.set(id, binding)
    if (record) {
      this.providers.set(id, record.provider)
    }
    void (usableMove ? this.usableMoves.set(id, usableMove) : this.usableMoves.delete(id))
    const moved = this.isMoved?.(id, limited)
    const allowed = selectionAuthorized(auto, record, limited, savedMove, moved)
    recordAccountSelection(
      this.selections,
      id,
      hit.cut,
      movedTo,
      savedMove,
      now,
      this.manualWakes.has(id) || allowed,
      (account) => (record ? auto?.accountLabel?.(record.provider, account) : undefined)
    )
    this.relaunched.note(id, hit.cut, relaunchedOn, hit.launchFence, now, limited.turnEndedAt)
    return true
  }

  attributionBinding = (id: string): UsageLimitAttributionBinding | undefined =>
    this.bindings.get(id)

  movedForCut = (id: string, cut: HostUsageLimitCut & SwitchReset) =>
    this.selections.get(id)?.cut === switchFreeIdentity(cut)

  hasAuthorizedSelection(id: string, cut: HostUsageLimitCut): boolean {
    const selection = this.selections.get(id)
    const at = selection?.at ?? selection?.scheduledReset
    return at !== undefined && this.movedForCut(id, cut)
  }

  moveBlocked = async (id: string, cut: HostUsageLimitCut): Promise<boolean> => {
    if (!this.movedForCut(id, cut)) {
      return false
    }
    const lf = this.bindings.get(id)?.launchFence
    return this.cutAgentHasOpenWork(
      id,
      lf !== undefined && cut.fence !== undefined && lf > cut.fence ? lf : cut.fence
    )
  }

  hasUsableSelection(id: string, cut: HostUsageLimitCut): boolean {
    const selected = this.usableMoves.get(id)
    return selected?.cut === switchFreeIdentity(cut) && selected.label !== null
  }

  approveManualWake = (id: string): void => void this.manualWakes.add(id)
  clearManualWake = (id: string): void => {
    const selection = this.selections.get(id)
    if (this.manualWakes.delete(id) && selection) {
      delete selection.at
      delete selection.scheduledReset
    }
  }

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
      this.attribution.forEach((m) => m.delete(id))
      this.relaunched.forget(id)
    }
    return holds
  }

  private readonly attribution = [
    this.scopes,
    this.bindings,
    this.usableMoves,
    this.manualWakes,
    this.selections
  ]
  private readonly maps = [this.holds, this.providers, this.recovered.entries, ...this.attribution]

  retain(shown: ReadonlySet<string>): void {
    this.maps.forEach((c) => [...c.keys()].forEach((id) => !shown.has(id) && c.delete(id)))
    ;[this.savedAccounts, this.relaunched].forEach((c) => c.retain(shown))
  }

  clear(): void {
    this.maps.forEach((c) => c.clear())
    ;[this.savedAccounts, this.relaunched].forEach((c) => c.clear())
    this.beginPass()
  }

  withSwitchReset = <T extends NativeChatUsageLimitCut>(id: string, cut: T): T & SwitchReset =>
    withMovedCutReset(
      this.recovered.get(id, cut),
      accountSwitchReset(id, cut, this.selections, this.relaunched)
    )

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
    const moved = this.selections.get(id)
    const movedCut = moved?.cut === switchFreeIdentity(limited)
    const recovery = this.recovered.get(id, limited)
    const cut = movedCut
      ? { ...limited, resetsAt: effectiveAccountReset(moved, limited.resetsAt) }
      : recovery
        ? { ...limited, resetsAt: Math.min(limited.resetsAt, recovery.at) }
        : limited
    let [scope, hold] = [this.scopes.get(id), this.holds.get(id)]
    const relaunchedCut = this.relaunched.at(id, switchFreeIdentity(limited)) !== undefined
    const awaitingRoom = limited.resetFromSwitch === true && relaunchedCut
    const outOfQuota =
      movedCut && moved.label !== undefined && moved.limitedUntil !== undefined
        ? { limitedAccount: moved.label, limitedAccountMethod: moved.method }
        : {}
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
      movedCut: movedCut && moved.at !== undefined,
      otherAccount: movedCut,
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
    const cutId = switchFreeIdentity(cut)
    const usable = this.usableMoves.get(id)
    const move = this.selections.get(id)
    const payerReset = cut.resetFromSwitch ? Infinity : cut.resetsAt
    const movedFree =
      move?.cut === cutId && move.at !== undefined && move.limitedUntil === undefined
    return usable?.cut === cutId && usable.label === null
      ? false
      : isAccountHoldReady({
          hold: this.verdict(id, cut, now),
          record: this.holds.get(id),
          scope: this.scopes.get(id),
          now,
          notBefore,
          payerReset: move?.cut !== cutId && this.recovered.get(id, cut) ? payerReset : undefined,
          movedFree
        })
  }
}
