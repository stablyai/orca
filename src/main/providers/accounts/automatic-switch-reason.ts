import type {
  ClaudeManagedAccount,
  CodexManagedAccount
} from '../../../shared/agent-accounts/managed-account-types'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { getRuntimeDesktopSurface } from '../../runtime/construction/runtime-desktop-surface'

const translate = (key: string, fallback: string, values: Record<string, string>) =>
  getRuntimeDesktopSurface().translateNotification?.(key, fallback, values) ??
  fallback.replace(/\{\{(\w+)\}\}/g, (_, name: string) => values[name] ?? '')

export type AutomaticAccountSwitchSkipReason =
  | 'no-other-account'
  | 'all-cooling-down'
  | 'all-paused'
  | 'not-signed-in'
  | 'history-cannot-move'
  | 'no-saved-accounts'

export const pickAutomaticSwitchSkipReason = (flags: {
  historyBlocked?: boolean
  coolingDown?: boolean
  notSignedIn?: boolean
  paused?: boolean
}): AutomaticAccountSwitchSkipReason =>
  flags.historyBlocked
    ? 'history-cannot-move'
    : flags.coolingDown
      ? 'all-cooling-down'
      : flags.notSignedIn
        ? 'not-signed-in'
        : flags.paused
          ? 'all-paused'
          : 'no-other-account'

export function otherHostAccountsSkipReason(
  accounts: readonly (ClaudeManagedAccount | CodexManagedAccount)[],
  activeId: string | null,
  paused: ReadonlySet<string>
): 'no-other-account' | 'all-paused' | undefined {
  const other = accounts.filter(
    (a) =>
      a.id !== activeId &&
      ('managedAuthPath' in a ? a.managedAuthRuntime : a.managedHomeRuntime) !== 'wsl' &&
      !('managedHomePath' in a && parseWslUncPath(a.managedHomePath))
  )
  return other.some((a) => !paused.has(a.id))
    ? undefined
    : other.length
      ? 'all-paused'
      : 'no-other-account'
}

export function automaticAccountSwitchReasonText(
  reason: AutomaticAccountSwitchSkipReason,
  agent: string
): string {
  switch (reason) {
    case 'no-other-account':
      return translate(
        'accounts.automaticSwitchReason.noOtherAccount',
        "Didn't switch {{agent}} accounts: no other saved account.",
        { agent }
      )
    case 'all-cooling-down':
      return translate(
        'accounts.automaticSwitchReason.allCoolingDown',
        "Didn't switch {{agent}} accounts: all other saved accounts are cooling down.",
        { agent }
      )
    case 'all-paused':
      return translate(
        'accounts.automaticSwitchReason.allPaused',
        "Didn't switch {{agent}} accounts: all other saved accounts are paused.",
        { agent }
      )
    case 'not-signed-in':
      return translate(
        'accounts.automaticSwitchReason.notSignedIn',
        "Didn't switch {{agent}} accounts: no other saved account is signed in.",
        { agent }
      )
    case 'history-cannot-move':
      return translate(
        'accounts.automaticSwitchReason.historyCannotMove',
        "Didn't switch {{agent}} accounts: this chat's history can't move to the next account.",
        { agent }
      )
    case 'no-saved-accounts':
      return translate(
        'accounts.automaticSwitchReason.noSavedAccounts',
        "Didn't switch accounts: Orca has no saved accounts for {{agent}}.",
        { agent }
      )
  }
}
