import { accountSwitchCandidates } from '#shared/agent-accounts/next-account-in-order'
import type {
  ManagedDataAccountProvider,
  ManagedDataAccountSummary
} from '../../shared/agent-accounts/managed-account-types'
import {
  automaticAccountSwitchAfter,
  cutCooldownResetAt,
  nextAutomaticAccountSwitchState,
  readAutomaticAccountSwitchHandledCuts
} from '../../shared/settings/host-owned-settings'
import { readPausedAccountIds } from '../../shared/settings/paused-accounts'
import { automaticSwitchCutIdentity } from '../providers/accounts/automatic-account-switch'
import type {
  AutomaticAccountSwitchCut,
  AutomaticSwitchAdapter
} from '../providers/accounts/automatic-switch-adapter'
import {
  pickAutomaticSwitchSkipReason,
  sameAutomaticSwitchSettings,
  type AccountSwitchSettings
} from '../providers/accounts/automatic-switch-reason'
import { modelIntegration, profileResolver } from './profile-sign-in-marks'
import type { AccountSwitchStatePatch } from '../providers/accounts/automatic-account-switch'
import type { ManagedDataAccountService } from './service'

export type ManagedDataSwitchDeps = {
  settings: () => AccountSwitchSettings
  saveState: (patch: AccountSwitchStatePatch) => void
  service: () => Pick<
    ManagedDataAccountService,
    'list' | 'environmentForAccount' | 'select' | 'onChanged'
  >
  stateKey: (now: number, extra: string) => string
  now: () => number
}

function isAvailableTarget(accounts: readonly ManagedDataAccountSummary[], id: string): boolean {
  return accounts.some((account) => account.id === id && account.signedOutAt === undefined)
}

export function profileSkipReason(
  account: ManagedDataAccountSummary,
  paused: Set<string>,
  cooldowns: Record<string, number>,
  now: number
) {
  return paused.has(account.id)
    ? 'paused'
    : account.signedOutAt !== undefined
      ? 'notSignedIn'
      : (cooldowns[account.id] ?? 0) > now
        ? 'coolingDown'
        : undefined
}

/** New chats move to the next usable profile; a limited chat keeps its own profile's store. */
export function createManagedDataSwitchAdapter(
  provider: ManagedDataAccountProvider,
  label: string,
  deps: ManagedDataSwitchDeps
): AutomaticSwitchAdapter & {
  hopAfterSignOut(id: string): Promise<void>
  signedIn(id: string): void
} {
  // The profile this adapter last moved new chats to, until a chat there signs in or a person
  // picks another one; a sign-in failure there moves on.
  let onward: { to: string; integration?: string; hops: number } | undefined
  let moving = false
  // The service reports every profile change, so the sweep's stamp needs no disk read.
  let revision = 0
  let watched: ReturnType<ManagedDataSwitchDeps['service']> | undefined
  const profileRevision = () => {
    const service = deps.service()
    if (service !== watched) {
      watched = service
      revision += 1
      service.onChanged(() => {
        revision += 1
        if (onward && !moving && service.list(provider).activeAccountId !== onward.to) {
          onward = undefined
        }
      })
    }
    return revision
  }
  return {
    provider,
    label,
    after: () => automaticAccountSwitchAfter(deps.settings(), provider),
    idle: () => true,
    stateKey: (now) => deps.stateKey(now, `:${profileRevision()}`),
    switch: async ({ cuts, isCurrent, commitAtCut }) => {
      profileRevision()
      let settings = deps.settings()
      const now = deps.now()
      const after = automaticAccountSwitchAfter(settings, provider)
      if (after >= now) {
        return
      }
      const service = deps.service()
      const state = service.list(provider)
      const profileOf = profileResolver(provider, state, service)
      const handled = readAutomaticAccountSwitchHandledCuts(settings, provider)
      const cutId = (c: AutomaticAccountSwitchCut) => automaticSwitchCutIdentity(c.id, c.cut)
      const pending = cuts.filter(
        (c) =>
          !c.onward &&
          c.cut.turnEndedAt > after &&
          cutCooldownResetAt(c.cut, now) > now &&
          !handled.has(cutId(c)) &&
          isCurrent(c)
      )
      const labelOf = (id: string) => state.accounts.find((a) => a.id === id)?.label ?? id
      const active = state.accounts.find((a) => a.id === state.activeAccountId)
      const onActive: AutomaticAccountSwitchCut[] = []
      const stays: AutomaticAccountSwitchCut[] = []
      const profiles = new Map<AutomaticAccountSwitchCut, string>()
      for (const cut of pending) {
        const profile = profileOf(cut.home)
        if (profile && active) {
          profiles.set(cut, profile)
          ;(profile === active.id ? onActive : stays).push(cut)
        }
      }
      const staysOn = (list: readonly AutomaticAccountSwitchCut[], to: string) =>
        list.map((cut) => ({
          cut,
          reason: 'stays-on-profile' as const,
          profiles: { from: labelOf(profiles.get(cut)!), to }
        }))
      if (!active) {
        return
      }
      // Record verified source profile cooldowns independently of backup availability or switch outcome.
      const limits: Record<string, number> = {}
      for (const cut of [...stays, ...onActive]) {
        const profile = profiles.get(cut)!
        const acc = state.accounts.find((a) => a.id === profile)
        const intg = modelIntegration(provider, cut.record?.options?.model)
        if (!intg || !acc || acc.integrations.includes(intg)) {
          limits[profile] = Math.max(limits[profile] ?? 0, cutCooldownResetAt(cut.cut, now))
        }
      }
      const staysIds = stays.map(cutId)
      const savedCooldowns = settings.accountCooldowns?.[provider] ?? {}
      // Only a longer cooldown is written; these cuts stay unhandled so their notes can retry.
      const recordStays = () => {
        if (
          Object.entries(limits).some(([profile, until]) => until > (savedCooldowns[profile] ?? 0))
        ) {
          const { accountCooldowns } = nextAutomaticAccountSwitchState(
            deps.settings(),
            provider,
            undefined,
            0,
            [],
            now,
            limits
          )
          deps.saveState({ accountCooldowns })
          settings = deps.settings()
        }
      }
      const cooldowns = { ...savedCooldowns }
      for (const [profile, until] of Object.entries(limits)) {
        cooldowns[profile] = Math.max(cooldowns[profile] ?? 0, until)
      }
      const paused = readPausedAccountIds(settings, provider)
      const seen = { coolingDown: false, paused: false, notSignedIn: false }
      // Every saved profile is a destination unless paused, known signed out or cooling down.
      const firstUsable = (accounts: readonly ManagedDataAccountSummary[]) =>
        accounts.find((account) => {
          const verdict = profileSkipReason(account, paused, cooldowns, now)
          if (verdict) {
            seen[verdict] = true
          }
          return !verdict
        })
      const candidates = accountSwitchCandidates(
        state.accounts,
        active.id,
        settings.automaticAccountSwitchStrategy
      )
      // The first limited chat that another profile can take picks the next profile.
      let trigger: AutomaticAccountSwitchCut | undefined
      let next: ManagedDataAccountSummary | undefined
      let integration: string | undefined
      for (const cut of onActive) {
        integration = modelIntegration(provider, cut.record?.options?.model)
        // A model login that isn't one of the profile's saved integrations isn't the profile's.
        if (integration && !active.integrations.includes(integration)) {
          continue
        }
        next = firstUsable(
          candidates.filter((account) => !integration || account.integrations.includes(integration))
        )
        if (next) {
          trigger = cut
          break
        }
      }
      if (!trigger || !next) {
        recordStays()
        const reason = Object.values(seen).some(Boolean)
          ? pickAutomaticSwitchSkipReason(seen)
          : undefined
        // With no other profile at all, nothing changes for these chats.
        return reason
          ? { reasons: [...onActive, ...stays].map((cut) => ({ cut, reason })) }
          : stays.length
            ? { reasons: staysOn(stays, active.label) }
            : undefined
      }
      const target = next
      recordStays()
      const resetAt = Math.max(...onActive.map((c) => cutCooldownResetAt(c.cut, now)))
      const handledIds = [...onActive.map(cutId), ...staysIds]
      const triggerCut = trigger
      const moved = await commitAtCut(triggerCut, async () => {
        const stillWanted = () =>
          isCurrent(triggerCut) &&
          cutCooldownResetAt(triggerCut.cut, deps.now()) > deps.now() &&
          sameAutomaticSwitchSettings(provider, settings, deps.settings())
        if (!stillWanted()) {
          return false
        }
        // Counted only when this switch made the move: a person who already picked the target
        // leaves `applied` false. A pause or switch-off that lands while it waits still wins.
        let applied = false
        await service
          .select(provider, target.id, (current, accounts) => {
            applied =
              current === active.id && isAvailableTarget(accounts, target.id) && stillWanted()
            moving = applied
            return applied
          })
          .finally(() => {
            moving = false
          })
        if (applied) {
          onward = { to: target.id, ...(integration ? { integration } : {}), hops: 0 }
          // Recorded after the move: a crash in between leaves the limited chat on a profile the
          // selection already left, which the next pass records as cooling.
          deps.saveState(
            nextAutomaticAccountSwitchState(
              deps.settings(),
              provider,
              active.id,
              resetAt,
              handledIds,
              deps.now(),
              limits
            )
          )
        }
        return applied
      })
      return moved ? { reasons: staysOn([...onActive, ...stays], target.label) } : undefined
    },
    // A profile this switch moved to failed to sign in: move on to the next one, at most 3 times.
    signedIn: (id) => {
      if (onward?.to.toLowerCase() === id.toLowerCase()) {
        onward = undefined
      }
    },
    // A profile this switch moved to failed to sign in: move on to the next one, at most 3 times.
    hopAfterSignOut: async (id) => {
      const from = onward
      if (from?.to.toLowerCase() !== id.toLowerCase()) {
        return
      }
      // Repeated failures on a marked profile do not emit another sign-out.
      while (onward === from) {
        const settings = deps.settings()
        if (automaticAccountSwitchAfter(settings, provider) === Infinity) {
          return
        }
        const service = deps.service()
        const state = service.list(provider)
        if (
          !state.accounts.some((account) => account.id === from.to) ||
          state.activeAccountId !== from.to ||
          from.hops >= Math.min(3, state.accounts.length - 1)
        ) {
          return
        }
        const cooldowns = settings.accountCooldowns?.[provider] ?? {}
        const paused = readPausedAccountIds(settings, provider)
        const now = deps.now()
        const next = accountSwitchCandidates(
          state.accounts,
          from.to,
          settings.automaticAccountSwitchStrategy
        ).find(
          (account) =>
            !profileSkipReason(account, paused, cooldowns, now) &&
            (!from.integration || account.integrations.includes(from.integration))
        )
        if (!next) {
          return
        }
        let applied = false
        let reselect = false
        await service
          .select(provider, next.id, (current, accounts) => {
            const latest = deps.settings()
            const ownsProfile = onward === from && current === from.to
            applied =
              ownsProfile &&
              isAvailableTarget(accounts, next.id) &&
              sameAutomaticSwitchSettings(provider, settings, latest)
            reselect =
              ownsProfile && !applied && automaticAccountSwitchAfter(latest, provider) !== Infinity
            moving = applied
            return applied
          })
          .finally(() => {
            moving = false
          })
        if (onward === from && !reselect) {
          onward = applied ? { ...from, to: next.id, hops: from.hops + 1 } : undefined
        }
      }
    }
  }
}
