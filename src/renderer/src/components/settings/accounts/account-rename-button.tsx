import { Pencil } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { ProviderAccountRuntimeView } from '../../provider-accounts/provider-account-visibility'
import type { RenameAccountTarget } from './accounts-pane-types'
import { AccountRowActionButton } from './provider-account-list'

export function renameTargetFor(
  provider: RenameAccountTarget['provider'],
  account: { id: string; email: string; displayName?: string },
  runtime: ProviderAccountRuntimeView
): RenameAccountTarget {
  return {
    provider,
    id: account.id,
    email: account.email,
    displayName: account.displayName ?? null,
    runtime
  }
}

// Names never touch the sign-in, so signed-out and busy accounts stay renameable.

export function AccountRenameButton({
  disabled,
  pending,
  onRename,
  t = translate
}: {
  disabled: boolean
  pending: boolean
  onRename: () => void
  t?: Translate
}): React.JSX.Element {
  return (
    <AccountRowActionButton
      icon={<Pencil className="size-3.5" />}
      label={t('accounts.rename.action', 'Rename')}
      onClick={(event) => {
        event.stopPropagation()
        onRename()
      }}
      disabled={disabled}
      pending={pending}
    />
  )
}
