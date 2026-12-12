import type {
  ManagedDataAccountProvider,
  ManagedDataAccountsState,
  ManagedDataAccountSummary
} from '../../shared/agent-accounts/managed-account-types'
import {
  isLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  automaticAccountSwitchAfter,
  cutCooldownResetAt,
  nextAutomaticAccountSwitchState,
  readAutomaticAccountSwitchHandledCuts
} from '../../shared/settings/host-owned-settings'
import { readPausedAccountIds } from '../../shared/settings/paused-accounts'
import { normalizeRuntimePathForComparison } from '../../shared/file-access/cross-platform-path'
import { automaticSwitchCutIdentity } from '../providers/accounts/automatic-account-switch'
import type {
  AutomaticAccountSwitchCut,
  AutomaticSwitchAdapter,
  AutomaticSwitchTerminalAdapter
} from '../providers/accounts/automatic-switch-adapter'
import {
  restoreAutomaticSwitchStatePatch,
  sameAutomaticSwitchSettings,
  type AccountSwitchSettings
} from '../providers/accounts/automatic-switch-reason'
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

/** Resolves the saved profile a chat's launch ran on, from one read of the profile list;
 *  undefined for the user's own store or another home. */
function profileResolver(
  provider: ManagedDataAccountProvider,
  state: ManagedDataAccountsState,
  service: Pick<ManagedDataAccountService, 'environmentForAccount'>
): (home: AgentSessionAccountHome) => string | undefined {
  const byId = new Map(state.accounts.map((a) => [a.id.toLowerCase(), a.id]))
  let byPath: Map<string, string> | undefined
  return (home) => {
    if (!isLegacyAgentSessionAccountHome(home)) {
      const locator = home.locator
      return provider === 'opencode' && locator.kind === 'managed'
        ? byId.get(locator.managedProfileId.toLowerCase())
        : undefined
    }
    byPath ??= new Map(
      state.accounts.flatMap((a) => {
        try {
          const own = service.environmentForAccount(provider, a.id, state).XDG_DATA_HOME
          return [[normalizeRuntimePathForComparison(own), a.id] as const]
        } catch {
          return []
        }
      })
    )
    return byPath.get(normalizeRuntimePathForComparison(home.path))
  }
}

// OpenCode model ids are `<integration>/<model>`; a profile without that integration cannot run it.
const runsModel = (
  provider: ManagedDataAccountProvider,
  account: ManagedDataAccountSummary,
  model: string | undefined
) => {
  const integration =
    provider === 'opencode' && model?.includes('/') ? model.slice(0, model.indexOf('/')) : undefined
  return !integration || account.integrations.includes(integration)
}

/** New chats move to the next usable profile; a limited chat keeps its own profile's store. */
export function createManagedDataSwitchAdapter(
  provider: ManagedDataAccountProvider,
  key: string,
  label: string,
  deps: ManagedDataSwitchDeps
): AutomaticSwitchAdapter {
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
      })
    }
    return revision
  }
  return {
    provider: key,
    label,
    after: () => automaticAccountSwitchAfter(deps.settings(), provider),
    idle: () => true,
    stateKey: (now) => deps.stateKey(now, `:${profileRevision()}`),
    ...(deps.terminal ? { terminal: deps.terminal } : {}),
    switch: async ({ cuts, isCurrent, commitAtCut }) => {
      const settings = deps.settings()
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
        // A terminal names the profile its launch recorded; its cut's home is the host's.
        const profile = cut.subject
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
      const staysIds = stays.map(cutId)
      const savedCooldowns = settings.accountCooldowns?.[provider] ?? {}
      // Only a longer cooldown is written; these cuts stay unhandled so their notes can retry.
      const recordStays = () => {
        if (
          Object.entries(limits).some(([profile, until]) => until > (savedCooldowns[profile] ?? 0))
        ) {
          deps.saveState(
            nextAutomaticAccountSwitchState(
              deps.settings(),
              provider,
              undefined,
              0,
              [],
              now,
              limits
            )
          )
        }
      }
      const cooldowns = { ...savedCooldowns }
      for (const [profile, until] of Object.entries(limits)) {
        cooldowns[profile] = Math.max(cooldowns[profile] ?? 0, until)
      }
      const paused = readPausedAccountIds(settings, provider)
      const start = state.accounts.indexOf(active)
      const rotation = [...state.accounts.slice(start + 1), ...state.accounts.slice(0, start)]
      // The first limited chat whose model another usable profile runs picks the next profile.
      let trigger: AutomaticAccountSwitchCut | undefined
      let next: ManagedDataAccountSummary | undefined
      let cooling = false
      for (const cut of onActive) {
        const model = cut.record?.options?.model ?? cut.subject?.model
        if (!runsModel(provider, active, model)) {
          continue
        }
        const others = rotation.filter((a) => !paused.has(a.id) && runsModel(provider, a, model))
        next = others.find((a) => !((cooldowns[a.id] ?? 0) > now))
        cooling ||= others.length > 0
        if (next) {
          trigger = cut
          break
        }
      }
      if (!trigger || !next) {
        recordStays()
        // With no other profile that runs these models, nothing changes for these chats.
        return cooling
          ? {
              reasons: [...onActive, ...stays].map((cut) => ({
                cut,
                reason: 'all-cooling-down' as const
              }))
            }
          : stays.length
            ? { reasons: staysOn(stays, active.label) }
            : undefined
      }
      const target = next
      const resetAt = Math.max(...onActive.map((c) => cutCooldownResetAt(c.cut, now)))
      const handledIds = [...onActive.map(cutId), ...staysIds]
      const triggerCut = trigger
      const moved = await commitAtCut(triggerCut, async () => {
        const nowAtCommit = deps.now()
        const before = deps.settings()
        if (
          !isCurrent(triggerCut) ||
          cutCooldownResetAt(triggerCut.cut, nowAtCommit) <= nowAtCommit ||
          !sameAutomaticSwitchSettings(provider, settings, before)
        ) {
          return false
        }
        const recorded = nextAutomaticAccountSwitchState(
          before,
          provider,
          active.id,
          resetAt,
          handledIds,
          nowAtCommit,
          limits
        )
        deps.saveState(recorded)
        const saved = deps.settings()
        // A pause or switch-off that lands while the selection waits its turn still wins.
        const stillWanted = () => sameAutomaticSwitchSettings(provider, saved, deps.settings())
        let selected = false
        try {
          const after = await service.select(
            provider,
            target.id,
            (current) =>
              current === active.id &&
              stillWanted() &&
              isCurrent(triggerCut) &&
              cutCooldownResetAt(triggerCut.cut, deps.now()) > deps.now()
          )
          selected = after.activeAccountId === target.id
          return selected
        } finally {
          if (!selected) {
            const patch = restoreAutomaticSwitchStatePatch(
              deps.settings(),
              before,
              recorded,
              provider
            )
            if (patch) {
              deps.saveState(patch)
            }
          }
        }
      })
      return moved ? { reasons: staysOn([...onActive, ...stays], target.label) } : undefined
    }
  }
}
