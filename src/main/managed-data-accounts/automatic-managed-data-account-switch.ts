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
  AutomaticSwitchAdapter,
  AutomaticSwitchTerminalAdapter
} from '../providers/accounts/automatic-switch-adapter'
import {
  pickAutomaticSwitchSkipReason,
  sameAutomaticSwitchSettings,
  type AccountSwitchSettings
} from '../providers/accounts/automatic-switch-reason'
import { isSharedOpenCodeAccountHome } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import * as marks from './profile-sign-in-marks'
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
  terminal?: AutomaticSwitchTerminalAdapter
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
    ...(deps.terminal ? { terminal: deps.terminal } : {}),
    switch: async ({ cuts, isCurrent, commitAtCut }) => {
      profileRevision()
      const settings = deps.settings()
      const now = deps.now()
      const after = automaticAccountSwitchAfter(settings, provider)
      if (after >= now) {
        return
      }
      const service = deps.service()
      const state = service.list(provider)
      const profileOf = marks.profileResolver(provider, state, service)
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
        const profile =
          cut.subject || (provider === 'opencode' && isSharedOpenCodeAccountHome(cut.home))
            ? state.accounts.find((a) => a.id === cut.launchedAccountId)?.id
            : profileOf(cut.home)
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
      // A chat limited on a profile the selection already left keeps that profile cooling too.
      const limits: Record<string, number> = {}
      for (const cut of stays) {
        const profile = profiles.get(cut)!
        limits[profile] = Math.max(limits[profile] ?? 0, cutCooldownResetAt(cut.cut, now))
      }
      const savedCooldowns = settings.accountCooldowns?.[provider] ?? {}
      const recordStays = () => {
        if (Object.entries(limits).some(([p, until]) => until > (savedCooldowns[p] ?? 0))) {
          const s = deps.settings()
          deps.saveState(
            nextAutomaticAccountSwitchState(s, provider, undefined, 0, [], now, limits)
          )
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
          const verdict = paused.has(account.id)
            ? 'paused'
            : account.signedOutAt !== undefined
              ? 'notSignedIn'
              : (cooldowns[account.id] ?? 0) > now
                ? 'coolingDown'
                : undefined
          return verdict ? ((seen[verdict] = true), false) : true
        })
      const start = state.accounts.indexOf(active)
      const rotation = [...state.accounts.slice(start + 1), ...state.accounts.slice(0, start)]
      // The first limited chat that another profile can take picks the next profile.
      let trigger: AutomaticAccountSwitchCut | undefined
      let next: ManagedDataAccountSummary | undefined
      let integration: string | undefined
      for (const cut of onActive) {
        integration = marks.modelIntegration(
          provider,
          cut.record?.options?.model ?? cut.subject?.model
        )
        // A model login that isn't one of the profile's saved integrations isn't the profile's.
        if (integration && !active.integrations.includes(integration)) {
          continue
        }
        // A terminal stop that names no model could have used any of the active profile's logins.
        const needs = integration ? [integration] : cut.subject ? active.integrations : []
        next = firstUsable(
          rotation.filter((account) => needs.every((id) => account.integrations.includes(id)))
        )
        if (next) {
          trigger = cut
          break
        }
      }
      const continueOn = settings.nativeChatAutoContinueAfterUsageLimit !== false
      const sharedResult = (
        list: readonly AutomaticAccountSwitchCut[],
        dest: ManagedDataAccountSummary,
        from: string
      ) => marks.sharedOpenCodeSwitchResult(provider, list, dest, from, continueOn, staysOn)
      if (!trigger || !next) {
        recordStays()
        const activeOk =
          !paused.has(active.id) &&
          active.signedOutAt === undefined &&
          !((cooldowns[active.id] ?? 0) > now)
        const joined =
          !onActive.length && stays.length && activeOk
            ? sharedResult(stays, active, labelOf(profiles.get(stays[0])!))
            : undefined
        if (joined) {
          return joined
        }
        const reason = Object.values(seen).some(Boolean)
          ? pickAutomaticSwitchSkipReason(seen)
          : undefined
        return reason
          ? { reasons: [...onActive, ...stays].map((cut) => ({ cut, reason })) }
          : stays.length
            ? { reasons: staysOn(stays, active.label) }
            : undefined
      }
      const target = next
      const resetAt = Math.max(...onActive.map((c) => cutCooldownResetAt(c.cut, now)))
      const handledIds = [...onActive, ...stays].map(cutId)
      const triggerCut = trigger
      let selectedTarget = target
      const moved = await commitAtCut(triggerCut, async () => {
        const stillWanted = () =>
          isCurrent(triggerCut) &&
          cutCooldownResetAt(triggerCut.cut, deps.now()) > deps.now() &&
          sameAutomaticSwitchSettings(provider, settings, deps.settings())
        if (!stillWanted()) {
          return false
        }
        let applied = false
        const updated = await service
          .select(provider, target.id, (current) => {
            applied = current === active.id && stillWanted()
            moving = applied
            return applied
          })
          .finally(() => {
            moving = false
          })
        if (applied) {
          selectedTarget = updated.accounts.find((a) => a.id === target.id) ?? target
          onward = { to: target.id, ...(integration ? { integration } : {}), hops: 0 }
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
      const all = [...onActive, ...stays]
      return moved
        ? (sharedResult(all, selectedTarget, active.label) ?? {
            reasons: staysOn(all, selectedTarget.label)
          })
        : undefined
    },
    signedIn: (id) => {
      if (onward?.to.toLowerCase() === id.toLowerCase()) {
        onward = undefined
      }
    },
    hopAfterSignOut: async (id) => {
      const from = onward
      const settings = deps.settings()
      if (
        !from ||
        from.to.toLowerCase() !== id.toLowerCase() ||
        automaticAccountSwitchAfter(settings, provider) === Infinity
      ) {
        return
      }
      const service = deps.service()
      const state = service.list(provider)
      const index = state.accounts.findIndex((a) => a.id === from.to)
      if (
        index === -1 ||
        state.activeAccountId !== from.to ||
        from.hops >= Math.min(3, state.accounts.length - 1)
      ) {
        return
      }
      const cooldowns = settings.accountCooldowns?.[provider] ?? {}
      const paused = readPausedAccountIds(settings, provider)
      const now = deps.now()
      const next = [...state.accounts.slice(index + 1), ...state.accounts.slice(0, index)].find(
        (a) =>
          !paused.has(a.id) &&
          a.signedOutAt === undefined &&
          !((cooldowns[a.id] ?? 0) > now) &&
          (!from.integration || a.integrations.includes(from.integration))
      )
      if (!next) {
        return
      }
      let applied = false
      await service
        .select(provider, next.id, (current) => {
          applied =
            onward === from &&
            current === from.to &&
            sameAutomaticSwitchSettings(provider, settings, deps.settings())
          moving = applied
          return applied
        })
        .finally(() => {
          moving = false
        })
      if (onward === from) {
        onward = applied ? { ...from, to: next.id, hops: from.hops + 1 } : undefined
      }
    }
  }
}
