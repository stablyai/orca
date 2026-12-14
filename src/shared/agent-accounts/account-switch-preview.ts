import { accountsAfterInOrder } from './next-account-in-order'

export type AccountSwitchSkipReason =
  | 'integration'
  | 'wsl'
  | 'paused'
  | 'signed-out'
  | 'cooldown'
  | 'spent'
  | 'stale-token'
  | 'same-login'

export type AccountSwitchPreview = {
  next: { id: string; quotaKnown: boolean } | null
  skipped: { id: string; reason: AccountSwitchSkipReason }[]
}

export function previewAccountSwitch<Account extends { id: string }>(
  ordered: readonly Account[],
  activeId: string | null,
  assess: (account: Account) => AccountSwitchSkipReason | { quotaKnown: boolean }
): AccountSwitchPreview {
  const skipped: AccountSwitchPreview['skipped'] = []
  for (const account of accountsAfterInOrder(ordered, activeId)) {
    const result = assess(account)
    if (typeof result !== 'string') {
      return { next: { id: account.id, ...result }, skipped }
    }
    skipped.push({ id: account.id, reason: result })
  }
  return { next: null, skipped }
}
