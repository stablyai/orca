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
      : flags.paused
        ? 'all-paused'
        : flags.notSignedIn
          ? 'not-signed-in'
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
        "{{agent}} is out of usage. You only have one {{agent}} account saved, so there's nothing to switch to.",
        { agent }
      )
    case 'all-cooling-down':
      return translate(
        'accounts.automaticSwitchReason.allCoolingDown',
        'All your {{agent}} accounts are out of usage. Orca will switch when one resets.',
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
    case 'history-cannot-move':
      return translate(
        'accounts.automaticSwitchReason.historyCannotMove',
        "{{agent}} is out of usage, but this chat can't continue on another account. Start a new chat to use one.",
        { agent }
      )
    case 'no-saved-accounts':
      return translate(
        'accounts.automaticSwitchReason.noSavedAccounts',
        '{{agent}} is out of usage. Add another account in Settings to switch automatically.',
        { agent }
      )
  }
}
