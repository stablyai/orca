import type { ClaudeAccountPin } from '../../../../shared/agent-accounts/claude/claude-chat-account'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import {
  findClaudeAccount,
  getSelectedClaudeAccountIdForTarget
} from '../../selection/runtime-selection'
import { claudePinnedAccountMissing } from './claude-profile-launch-errors'

export type { ClaudeAccountPin }

/** The account id a pin names; null for the System default. Never falls back to the selection:
 *  that would run, and bill, another account. */
export function pinnedClaudeAccountId(
  pin: ClaudeAccountPin,
  isSaved: (accountId: string) => boolean
): string | null {
  if (pin.accountId !== null && !isSaved(pin.accountId)) {
    throw claudePinnedAccountMissing()
  }
  return pin.accountId
}

/** The saved account a host launch runs under: the one `pin` names, else the host selection. */
export function launchClaudeAccountId(
  settings: Pick<
    GlobalSettings,
    | 'claudeManagedAccounts'
    | 'activeClaudeManagedAccountId'
    | 'activeClaudeManagedAccountIdsByRuntime'
  >,
  pin: ClaudeAccountPin | undefined
): string | null {
  return pin
    ? pinnedClaudeAccountId(pin, (accountId) => Boolean(findClaudeAccount(settings, accountId)))
    : getSelectedClaudeAccountIdForTarget(settings, { runtime: 'host' })
}
