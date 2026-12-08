import { AccountRenameDialog } from './account-rename-dialog'
import type { AccountsPaneSectionModel, RenameAccountTarget } from './accounts-pane-types'

export function AccountsPaneRenameDialog({
  target,
  onClose,
  renameAccount
}: {
  target: RenameAccountTarget | null
  onClose: () => void
  renameAccount: AccountsPaneSectionModel['renameAccount']
}): React.JSX.Element {
  return (
    <AccountRenameDialog
      target={
        target
          ? {
              key: `${target.provider}:${target.id}`,
              fallbackLabel: target.email,
              displayName: target.displayName
            }
          : null
      }
      onClose={onClose}
      onSave={(displayName) => {
        if (target) {
          void renameAccount(target, displayName)
        }
      }}
    />
  )
}
