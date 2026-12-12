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
  AutomaticSwitchAdapter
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
  service: () => Pick<ManagedDataAccountService, 'list' | 'environmentForAccount' | 'select'>
  stateKey: (now: number, extra: string) => string
  now: () => number
}

/** The saved profile a chat's launch ran on; undefined for the user's own store or another home. */
function cutProfileId(
  provider: ManagedDataAccountProvider,
  home: AgentSessionAccountHome,
  state: ManagedDataAccountsState,
  dataHome: (id: string) => string | undefined
): string | undefined {
  if (!isLegacyAgentSessionAccountHome(home)) {
    const locator = home.locator
    return provider === 'opencode' && locator.kind === 'managed'
      ? state.accounts.find((a) => a.id.toLowerCase() === locator.managedProfileId.toLowerCase())
          ?.id
      : undefined
  }
  const path = normalizeRuntimePathForComparison(home.path)
  return state.accounts.find((a) => {
    const own = dataHome(a.id)
    return own !== undefined && normalizeRuntimePathForComparison(own) === path
  })?.id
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
  const dataHome = (id: string) => {
    try {
      return deps.service().environmentForAccount(provider, id).XDG_DATA_HOME
    } catch {
      return undefined
    }
  }
  return {
    provider: key,
    label,
    after: () => automaticAccountSwitchAfter(deps.settings(), provider),
    idle: () => true,
    stateKey: (now) => {
      const state = deps.service().list(provider)
      return deps.stateKey(
        now,
        `:${state.activeAccountId}:${state.accounts.map((a) => a.id).join(',')}`
      )
    },
    switch: async ({ cuts, isCurrent, commitAtCut }) => {
      const settings = deps.settings()
      const now = deps.now()
      const after = automaticAccountSwitchAfter(settings, provider)
      if (after >= now) {
        return
      }
      const state = deps.service().list(provider)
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
      for (const cut of pending) {
        const profile = cutProfileId(provider, cut.home, state, dataHome)
        if (profile && active && profile === active.id) {
          onActive.push(cut)
        } else if (profile && active) {
          stays.push(cut)
        }
      }
      const staysOn = (list: readonly AutomaticAccountSwitchCut[], to: string) =>
        list.map((cut) => ({
          cut,
          reason: 'stays-on-profile' as const,
          profiles: {
            from: labelOf(cutProfileId(provider, cut.home, state, dataHome)!),
            to
          }
        }))
      const trigger = onActive[0]
      if (!active || !trigger || !runsModel(provider, active, trigger.record?.options?.model)) {
        return stays.length && active ? { reasons: staysOn(stays, active.label) } : undefined
      }
      const cooldowns = settings.accountCooldowns?.[provider] ?? {}
      const paused = readPausedAccountIds(settings, provider)
      const start = state.accounts.indexOf(active)
      const others = [...state.accounts.slice(start + 1), ...state.accounts.slice(0, start)].filter(
        (a) => !paused.has(a.id) && runsModel(provider, a, trigger.record?.options?.model)
      )
      const next = others.find((a) => !((cooldowns[a.id] ?? 0) > now))
      if (!next) {
        // With no other profile that runs this model, nothing changes for this chat.
        return others.length
          ? {
              reasons: [...onActive, ...stays].map((cut) => ({
                cut,
                reason: 'all-cooling-down' as const
              }))
            }
          : undefined
      }
      const resetAt = Math.max(...onActive.map((c) => cutCooldownResetAt(c.cut, now)))
      const handledIds = onActive.map(cutId)
      const moved = await commitAtCut(trigger, async () => {
        const nowAtCommit = deps.now()
        const before = deps.settings()
        if (
          !isCurrent(trigger) ||
          resetAt <= nowAtCommit ||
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
          nowAtCommit
        )
        deps.saveState(recorded)
        let selected = false
        try {
          selected =
            (await deps.service().select(provider, next.id, active.id)).activeAccountId === next.id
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
      return moved ? { reasons: staysOn([...onActive, ...stays], next.label) } : undefined
    }
  }
}
