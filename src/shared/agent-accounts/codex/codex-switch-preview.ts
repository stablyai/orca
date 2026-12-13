import { isHostCodexSwitchAccount } from '../account-switch-usage'
import { previewManagedAccountSwitch } from '../managed-account-switch-preview'
import type { CodexManagedAccount } from '../managed-account-types'

type CodexPreviewAccount = Pick<
  CodexManagedAccount,
  'id' | 'managedHomeRuntime' | 'managedHomePath' | 'lastAuthenticatedAt' | 'signedOutAt'
>

export function previewCodexAccountSwitch({
  accounts,
  ...input
}: Omit<
  Parameters<typeof previewManagedAccountSwitch>[0],
  'accounts' | 'systemDefaultId' | 'modelWindow'
> & {
  accounts: readonly CodexPreviewAccount[]
}) {
  return previewManagedAccountSwitch({
    ...input,
    accounts: accounts.map((account) => ({ ...account, host: isHostCodexSwitchAccount(account) }))
  })
}
