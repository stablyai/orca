import type { ClaudeAccountPin } from '../../selection/claude-account-pins'
import { claudePinnedAccountMissing } from './claude-profile-launch-errors'

/** The account id a pin names; null for the System default. Never falls back to the selection. */
export function pinnedClaudeAccountId(
  pin: ClaudeAccountPin,
  isSaved: (accountId: string) => boolean
): string | null {
  if (pin.accountId !== null && !isSaved(pin.accountId)) {
    throw claudePinnedAccountMissing()
  }
  return pin.accountId
}
