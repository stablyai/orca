import type { ComponentProps } from 'react'
import { SYSTEM_DEFAULT_NAME_ID } from '#shared/agent-accounts/managed-account-display-names'
import { useTranslate } from '@/i18n/use-translate'
import { AccountCard } from './account-card'
import { renamingAccountKey } from './account-rename-runner'
import { AccountNameInlineEdit } from './account-name-inline-edit'
import { AccountRowMoreMenu } from './account-row-more-menu'
import { renameTargetFor, type AccountsPaneSectionModel } from './accounts-pane-types'
import { joinAccountDetails } from './scope/accounts-pane-runtime'

export function SystemDefaultAccountCard({
  model,
  provider,
  email,
  ...card
}: ComponentProps<typeof AccountCard> & {
  model: AccountsPaneSectionModel
  provider: 'claude' | 'codex'
  email?: string | null
}) {
  const t = useTranslate()
  const { accountRuntime, renameTarget, setRenameTarget, renameAccount, renamingAccountKeys } =
    model
  const host = accountRuntime.runtime === 'host'
  const state = provider === 'claude' ? model.claudeAccounts : model.codexAccounts
  const displayName = host ? state.systemDefaultDisplayName : undefined
  const fallback = t('auto.components.settings.AccountsPane.f2a265f8c7', 'System default')
  const label = joinAccountDetails([
    provider === 'claude' ? 'Claude' : 'Codex',
    displayName,
    fallback,
    email,
    accountRuntime.label
  ])
  const target = renameTargetFor(
    provider,
    { id: SYSTEM_DEFAULT_NAME_ID, email: email ?? '', displayName },
    accountRuntime
  )
  const editing = host && renameTarget?.provider === provider && renameTarget.id === target.id
  const pending = host && renamingAccountKeys.has(renamingAccountKey(target))
  const cancel = () =>
    setRenameTarget((current) =>
      current?.provider === provider && current.id === target.id ? null : current
    )
  return (
    <AccountCard
      {...card}
      label={label}
      editing={editing}
      renaming={pending}
      title={
        editing ? (
          <AccountNameInlineEdit
            displayName={displayName ?? null}
            fallbackLabel={fallback}
            onCancel={cancel}
            onSave={(name) => {
              cancel()
              void renameAccount(target, name)
            }}
          />
        ) : (
          (displayName ?? card.title)
        )
      }
      actions={
        host ? (
          <AccountRowMoreMenu
            accountLabel={label}
            reapply={
              card.active && card.onSelect && !card.selectDisabled
                ? { disabled: !!card.selecting || editing, onSelect: card.onSelect }
                : undefined
            }
            rename={{ disabled: editing, pending, onRename: () => setRenameTarget(target) }}
          />
        ) : undefined
      }
    />
  )
}
