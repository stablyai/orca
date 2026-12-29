import type {
  ClaudeManagedAccount,
  CodexManagedAccount
} from '../../../shared/agent-accounts/managed-account-types'
import {
  automaticAccountSwitchAfter,
  mergeAutomaticAccountSwitchHandledCuts,
  readAutomaticAccountSwitchHandledCuts,
  restoreAutomaticAccountSwitchProviderMap,
  type AutomaticAccountSwitchProvider,
  type AutomaticAccountSwitchSettings
} from '../../../shared/settings/host-owned-settings'
import { samePausedAccountIds } from '../../../shared/settings/paused-accounts'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { AntigravityAccountVault } from '../../antigravity/accounts/native-account-store'
import type { OrderedAccountProvider } from '../../../shared/agent-accounts/provider-account-order'
import {
  hasSwitchDestination,
  switchDestinationBlock,
  type SwitchDestinationAccount
} from '../../../shared/agent-accounts/switch-destination'
import { getRuntimeDesktopSurface } from '../../runtime/construction/runtime-desktop-surface'

export type AccountSwitchSettings = ReturnType<RuntimeStore['getSettings']> &
  Pick<
    AutomaticAccountSwitchSettings,
    | 'automaticAccountSwitching'
    | 'accountCooldowns'
    | 'accountFallbackCooldowns'
    | 'accountCooldownRefusedAt'
    | 'automaticAccountSwitchHandledCuts'
  > &
  Partial<Pick<GlobalSettings, 'httpProxyUrl' | 'httpProxyBypassRules' | 'pausedAccounts'>>

export type ManagedAccountLane = {
  provider: OrderedAccountProvider
  accounts: (
    settings: AccountSwitchSettings
  ) => readonly (ClaudeManagedAccount | CodexManagedAccount)[] | undefined
  hostId: (settings: AccountSwitchSettings) => string | null
}

export function sameAutomaticSwitchSettings(
  provider: AutomaticAccountSwitchProvider,
  before: AccountSwitchSettings,
  latest: AccountSwitchSettings,
  lane?: ManagedAccountLane
): boolean {
  if (before === latest) {
    return true
  }
  const shared =
    latest.automaticAccountSwitching === before.automaticAccountSwitching &&
    automaticAccountSwitchAfter(latest, provider) ===
      automaticAccountSwitchAfter(before, provider) &&
    latest.accountCooldowns?.[provider] === before.accountCooldowns?.[provider] &&
    latest.accountFallbackCooldowns?.[provider] === before.accountFallbackCooldowns?.[provider] &&
    latest.accountCooldownRefusedAt?.[provider] === before.accountCooldownRefusedAt?.[provider] &&
    latest.automaticAccountSwitchHandledCuts?.[provider] ===
      before.automaticAccountSwitchHandledCuts?.[provider] &&
    samePausedAccountIds(latest.pausedAccounts?.[provider], before.pausedAccounts?.[provider]) &&
    latest.agentDefaultEnv?.[provider] === before.agentDefaultEnv?.[provider] &&
    latest.httpProxyUrl === before.httpProxyUrl &&
    latest.httpProxyBypassRules === before.httpProxyBypassRules
  if (!shared || !lane) {
    return shared
  }
  return (
    lane.hostId(latest) === lane.hostId(before) &&
    lane.accounts(latest) === lane.accounts(before) &&
    latest.providerAccountOrder?.[lane.provider] === before.providerAccountOrder?.[lane.provider] &&
    (lane.provider !== 'codex' ||
      latest.codexShareHistoryAcrossAccounts === before.codexShareHistoryAcrossAccounts)
  )
}

export function recordHandledSwitchCuts(
  settings: Pick<AutomaticAccountSwitchSettings, 'automaticAccountSwitchHandledCuts'>,
  provider: AutomaticAccountSwitchProvider,
  handledCutIds: readonly string[]
): Pick<AutomaticAccountSwitchSettings, 'automaticAccountSwitchHandledCuts'> {
  const seen = readAutomaticAccountSwitchHandledCuts(settings, provider)
  return {
    automaticAccountSwitchHandledCuts: {
      ...settings.automaticAccountSwitchHandledCuts,
      [provider]: mergeAutomaticAccountSwitchHandledCuts(seen, handledCutIds)
    }
  }
}

type SwitchStatePatch = Pick<
  AutomaticAccountSwitchSettings,
  | 'accountCooldowns'
  | 'automaticAccountSwitchHandledCuts'
  | 'accountFallbackCooldowns'
  | 'accountCooldownRefusedAt'
>

export function restoreAutomaticSwitchStatePatch(
  latest: SwitchStatePatch,
  before: SwitchStatePatch,
  recorded: SwitchStatePatch,
  p: AutomaticAccountSwitchProvider
): SwitchStatePatch | null {
  const restore = restoreAutomaticAccountSwitchProviderMap
  if (
    latest.automaticAccountSwitchHandledCuts?.[p] !==
    recorded.automaticAccountSwitchHandledCuts?.[p]
  ) {
    return null
  }
  const patch: SwitchStatePatch = {
    automaticAccountSwitchHandledCuts: restore(
      latest.automaticAccountSwitchHandledCuts,
      p,
      before.automaticAccountSwitchHandledCuts?.[p]
    )
  }
  const refused = recorded.accountCooldownRefusedAt
  // A refusal noted during the failed switch keeps its mark.
  const sameRefusals =
    latest.accountCooldownRefusedAt?.[p] === (refused ?? before.accountCooldownRefusedAt)?.[p]
  if (sameRefusals && latest.accountCooldowns?.[p] === recorded.accountCooldowns?.[p]) {
    patch.accountCooldowns = restore(latest.accountCooldowns, p, before.accountCooldowns?.[p])
    if (refused) {
      patch.accountCooldownRefusedAt = restore(
        latest.accountCooldownRefusedAt,
        p,
        before.accountCooldownRefusedAt?.[p]
      )
    }
    const fb = recorded.accountFallbackCooldowns?.[p]
    if (fb !== undefined && latest.accountFallbackCooldowns?.[p] === fb) {
      patch.accountFallbackCooldowns = restore(
        latest.accountFallbackCooldowns,
        p,
        before.accountFallbackCooldowns?.[p]
      )
    }
  }
  return patch
}

export const translateAutomaticSwitchText = (
  key: string,
  fallback: string,
  values: Record<string, string>
) =>
  getRuntimeDesktopSurface().translateNotification?.(key, fallback, values) ??
  fallback.replace(/\{\{(\w+)\}\}/g, (_, name: string) => values[name] ?? '')
const translate = translateAutomaticSwitchText

export type AutomaticAccountSwitchSkipReason =
  | 'no-other-account'
  | 'all-cooling-down'
  | 'all-paused'
  | 'not-signed-in'
  | 'could-not-check'
  | 'history-cannot-move'
  | 'stays-on-profile'

export const pickAutomaticSwitchSkipReason = (flags: {
  historyBlocked?: boolean
  coolingDown?: boolean
  notSignedIn?: boolean
  couldNotCheck?: boolean
  paused?: boolean
}): AutomaticAccountSwitchSkipReason =>
  flags.historyBlocked
    ? 'history-cannot-move'
    : flags.coolingDown
      ? 'all-cooling-down'
      : flags.couldNotCheck
        ? 'could-not-check'
        : flags.paused
          ? 'all-paused'
          : flags.notSignedIn
            ? 'not-signed-in'
            : 'no-other-account'

export function otherHostAccountsSkipReason(
  accounts: readonly SwitchDestinationAccount[],
  activeId: string | null,
  paused: ReadonlySet<string>
): 'no-other-account' | 'all-paused' | undefined {
  return hasSwitchDestination(accounts, activeId, paused)
    ? undefined
    : accounts.some((a) => a.id !== activeId && switchDestinationBlock(a, paused) === 'paused')
      ? 'all-paused'
      : 'no-other-account'
}

export function automaticAccountSwitchReasonText(
  reason: AutomaticAccountSwitchSkipReason,
  { provider, label: agent }: { provider: AgentSessionRecord['provider']; label: string },
  profiles?: { from: string; to: string }
): string {
  switch (reason) {
    case 'stays-on-profile':
      return translate(
        'accounts.automaticSwitchReason.staysOnProfile',
        'This chat stays on {{from}}. New chats use {{to}}.',
        { from: profiles?.from ?? agent, to: profiles?.to ?? agent }
      )
    case 'no-other-account':
      if (provider === 'codex') {
        return translate(
          'accounts.automaticSwitchReason.noOtherCodexAccount',
          "{{agent}} is out of usage, and there's no other saved {{agent}} account to switch to. Automatic switching only moves to accounts saved in Orca, not System default.",
          { agent }
        )
      }
      return translate(
        'accounts.automaticSwitchReason.noOtherAccount',
        "{{agent}} is out of usage. You only have one {{agent}} account saved, so there's nothing to switch to.",
        { agent }
      )
    case 'all-cooling-down':
      return translate(
        'accounts.automaticSwitchReason.allCoolingDown',
        'All saved {{agent}} accounts are out of usage. This chat will continue once one resets.',
        { agent }
      )
    case 'all-paused':
      return translate(
        'accounts.automaticSwitchReason.allPaused',
        '{{agent}} is out of usage and your other accounts are paused. Resume one in Settings to switch.',
        { agent }
      )
    case 'not-signed-in':
      return translate(
        'accounts.automaticSwitchReason.notSignedIn',
        '{{agent}} is out of usage. Your other accounts need signing in again before Orca can switch.',
        { agent }
      )
    case 'could-not-check':
      return translate(
        'accounts.automaticSwitchReason.couldNotCheck',
        "Couldn't check the other {{agent}} accounts, so this chat stays on this one.",
        { agent }
      )
    case 'history-cannot-move':
      return translate(
        'accounts.automaticSwitchReason.historyCannotMove',
        "{{agent}} is out of usage, but this chat can't continue on another account. Start a new chat to use one.",
        { agent }
      )
  }
}

// Desktops and phones read this exact English (readAutomaticSwitchMove) and show their own words.
export function automaticAccountSwitchOnwardMovedText(from: string, to: string): string {
  return `${from} isn't signed in. Switched to ${to}.`
}

export function automaticAccountSwitchOnwardStoppedText(from: string, agent: string): string {
  return translate(
    'accounts.automaticSwitchReason.onwardStopped',
    '{{from}} is signed out, and no other {{agent}} account is ready. Sign in to {{from}} to continue.',
    { from, agent }
  )
}

export function markAntigravityVaultAccountSignedOut(
  service: {
    runPromptFreeUsageOp: <T>(
      op: (deps: {
        store: {
          read: () => Promise<AntigravityAccountVault>
          write: (vault: AntigravityAccountVault) => Promise<void>
        }
        withVaultWrite?: <R>(op: () => Promise<R>) => Promise<R>
      }) => Promise<T>
    ) => Promise<T | undefined>
  },
  accountId: string,
  signedOutAt: number
): Promise<boolean | undefined> {
  return service.runPromptFreeUsageOp((d) =>
    (d.withVaultWrite ?? ((op: () => Promise<boolean>) => op()))(async () => {
      const latest = await d.store.read()
      const saved = latest.accounts.find((e) => e.id === accountId)
      if (!saved || saved.updatedAt > signedOutAt) {
        return false
      }
      if ((saved.signedOutAt ?? -1) < signedOutAt) {
        saved.signedOutAt = signedOutAt
        await d.store.write(latest)
      }
      return true
    })
  )
}

export function stopOnwardSwitchCuts<T>(
  settings: Pick<AutomaticAccountSwitchSettings, 'automaticAccountSwitchHandledCuts'>,
  provider: AutomaticAccountSwitchProvider,
  cuts: readonly T[],
  cutIdOf: (cut: T) => string,
  reason: AutomaticAccountSwitchSkipReason,
  onwardFrom: string | undefined,
  hop: number | undefined,
  saveState: (
    patch: Pick<AutomaticAccountSwitchSettings, 'automaticAccountSwitchHandledCuts'>
  ) => void,
  stopEntryOf?: (cut: T) => string
) {
  saveState(
    recordHandledSwitchCuts(
      settings,
      provider,
      cuts.map((c) => (stopEntryOf ? stopEntryOf(c) : `${cutIdOf(c)}:stop`))
    )
  )
  return {
    reasons: cuts.map((cut) => ({
      cut,
      reason,
      ...(onwardFrom ? { onwardFrom } : {}),
      ...(hop !== undefined ? { hop } : {})
    }))
  }
}
