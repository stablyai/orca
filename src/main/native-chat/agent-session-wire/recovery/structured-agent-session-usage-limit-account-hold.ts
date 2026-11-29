import type { NativeChatUsageLimitCut } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'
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
  cutOnHitAccount,
  UsageLimitHitAccounts
} from './structured-agent-session-usage-limit-hit-account'
import {
  UsageLimitSavedAccountResets,
  type UsageLimitSavedAccountMove
} from './structured-agent-session-usage-limit-saved-accounts'
import {
  accountSwitchReset,
  accountSwitchRoom
} from './structured-agent-session-usage-limit-account-cache'
import {
  accountHoldReady,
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

type MovedSince = {
  cut: string
  to: AgentSessionAccountHome
  at: number
  /** The name of the account moved to, when it is out of quota too; '' when it has none. */
  label?: string
} & Partial<UsageLimitSavedAccountMove>

export class UsageLimitAccountHolds {
  private readonly holds = new Map<string, UsageLimitAccountHold>()
  private readonly scopes = new Map<string, UsageLimitAccountScope | undefined>()
  private readonly bindings = new Map<string, UsageLimitAttributionBinding>()
  private readonly providers = new Map<string, string>()
  private readonly movedSince = new Map<string, MovedSince>()
  /** See UsageLimitHitAccounts; read by a thread naming the chat's limit. */
  readonly hitAccounts = new UsageLimitHitAccounts()
  private readonly savedAccounts = new UsageLimitSavedAccountResets()
  private readonly relaunched = new UsageLimitRelaunchedCuts()
  private launchHomes = new Map<string, Promise<AgentSessionAccountHome | null>>()
  private readings = new Map<string, Promise<UsageLimitAccountScope | undefined>>()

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
    const read = host.usageLimitAutoContinue?.accountUsage
    const binding = {
      witness: record ? host.usageLimitAutoContinue?.accountWitness?.(record.provider) : undefined,
      launchFence: record?.launchedAccount?.fence,
      runtimeFence: record?.lease?.runtimeFence
    }
    let scope: UsageLimitAccountScope | undefined
    let movedTo: AgentSessionAccountHome | null = null
    let savedMove: UsageLimitSavedAccountMove | null = null
    let relaunchedOn: AgentSessionAccountHome | null = null
    // A failed resolution proves nothing; WSL resolves no launch home here.
    let onHit =
      !!record &&
      record.location.wslDistro !== null &&
      cutOnHitAccount({ hit, movedTo, ownHome: record.accountHome, selectedAccountId: undefined })
    if (record) {
      this.savedAccounts.note(record.provider, hit.accountId, limited.resetsAt)
    }
    try {
      // WSL readings never reach this host, so a WSL launch keeps the cut's own reset.
      if (record && record.location.wslDistro === null) {
        // Off WSL a launch home follows only the provider's selection, never the chat.
        const target = JSON.stringify([binding.witness, record.provider])
        let launch = this.launchHomes.get(target)
        if (!launch) {
          launch = (async () => (await host.launchAccountHome?.(record)) ?? null)()
          this.launchHomes.set(target, launch)
        }
        const home = (await launch) ?? record.accountHome
        movedTo = hit.home && !sameAccountHome(home, hit.home) ? home : null
        // In the same home, the selected saved account may be another than the one the cut hit.
        savedMove =
          !movedTo && hit.home
            ? this.savedAccounts.move(
                record.provider,
                hit.accountId,
                host.usageLimitAutoContinue?.launchAccountId?.(record),
                now
              )
            : null
        movedTo = savedMove ? home : movedTo
        relaunchedOn = hit?.relaunched ? home : null
        const selectedAccountId = host.usageLimitAutoContinue?.launchAccountId?.(record)
        onHit = cutOnHitAccount({
          hit,
          movedTo,
          home,
          ownHome: record.accountHome,
          selectedAccountId
        })
        const path = agentSessionAccountHomePath(home)
        if (read && home && path) {
          const key = JSON.stringify([binding.witness, record.provider, path])
          let reading = this.readings.get(key)
          if (!reading) {
            const pending = read(record.provider, home)
            this.readings.set(key, pending)
            reading = pending
          }
          scope = await reading
        }
      }
    } catch {
      onHit = false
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
    this.hitAccounts.note(id, onHit ? hit.cut : null, binding)
    const since = this.movedSince.get(id)
    if (!movedTo) {
      this.movedSince.delete(id)
    } else if (
      since?.cut !== hit.cut ||
      !sameAccountHome(since.to, movedTo) ||
      since.account !== savedMove?.account ||
      since.limitedUntil !== savedMove?.limitedUntil
    ) {
      // A move onto an account still out of quota frees the chat when that account resets.
      const label =
        record && savedMove?.limitedUntil !== undefined
          ? (host.usageLimitAutoContinue?.accountLabel?.(record.provider, savedMove.account) ?? '')
          : undefined
      this.movedSince.set(id, {
        cut: hit.cut,
        to: movedTo,
        at: savedMove?.limitedUntil ?? now,
        ...savedMove,
        ...(label !== undefined ? { label } : {})
      })
    }
    this.relaunched.note(
      id,
      hit?.cut ?? '',
      relaunchedOn,
      cutLaunch?.launchFence,
      now,
      limited.turnEndedAt
    )
  }

  /** What the chat's attribution was computed under; a send binds to this. */
  attributionBinding(id: string): UsageLimitAttributionBinding | undefined {
    return this.bindings.get(id)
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
      this.hitAccounts.forget(id)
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
    this.relaunched.retain(shown)
    this.hitAccounts.retain(shown)
  }

  clear(): void {
    this.holds.clear()
    this.scopes.clear()
    this.bindings.clear()
    this.providers.clear()
    this.movedSince.clear()
    this.hitAccounts.clear()
    this.savedAccounts.clear()
    this.relaunched.clear()
    this.beginPass()
  }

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
    const verdict = this.verdict(id, cut, now)
    return accountHoldReady(verdict, this.holds.get(id), this.scopes.get(id), now, notBefore)
  }
}
