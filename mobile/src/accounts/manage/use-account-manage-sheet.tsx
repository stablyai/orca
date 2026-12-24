// Rename, sign in again, reorder and remove one saved Claude or Codex account, as desktop Settings → Accounts does.
import { useState, type ReactNode } from 'react'
import type { AccessibilityActionEvent, AccessibilityActionInfo } from 'react-native'
import { ArrowDown, ArrowUp, LogIn, Pencil, Trash2 } from 'lucide-react-native'
import type { OrderedAccountProvider } from '../../../../src/shared/agent-accounts/provider-account-order'
import { getManagedAccountPrimaryLabel } from '../../../../src/shared/agent-accounts/managed-account-display-names'
import { MOBILE_ACCOUNT_REMOVE_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/protocol/account-runtime-capabilities'
import { ActionSheetModal, type ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import { ConfirmModal } from '../../components/sheets/ConfirmModal'
import { TextInputModal } from '../../components/sheets/TextInputModal'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { triggerError } from '../../platform/haptics/haptics'
import { useRuntimeCapability } from '../../transport/connection/use-runtime-capability'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { errorMessage } from '../../../../src/shared/errors/error-message'
import {
  movedAccountIds,
  removeManagedAccount,
  renameManagedAccount,
  saveProviderAccountOrder
} from './account-manage-operations'

type AccountManageRowProps = {
  onLongPress?: () => void
  accessibilityActions?: AccessibilityActionInfo[]
  onAccessibilityAction?: (event: AccessibilityActionEvent) => void
}

type ManagedAccount = {
  id: string
  email: string
  displayName?: string | null
  workspaceAccountId?: string | null
}

export type AccountManageTarget = {
  provider: OrderedAccountProvider
  account: ManagedAccount
}

export function useAccountManageSheet(input: {
  client: RpcClient | null
  connected: boolean
  /** The accounts on screen are current, so an action may act on them. */
  live: boolean
  /** The computer can sign an account in again from here. */
  canSignIn: boolean
  orderWritable: boolean
  /** The provider's roster as the screen orders it now, so Move up/down saves the whole current order. */
  orderedIds: (provider: OrderedAccountProvider) => readonly string[]
  onSignIn: (provider: OrderedAccountProvider, accountId: string) => void
  onBusyAccountId: (id: string | null) => void
  onChanged: () => Promise<void>
  onNotice: (notice: { title: string; message: string }) => void
  onToast: (message: string) => void
}): {
  /** The phone can do more than switch to the account: the row offers its sheet on long press. */
  available: boolean
  open: (target: AccountManageTarget) => void
  /** Long press and the screen reader's action that open the sheet; none while `blocked`. */
  rowProps: (target: AccountManageTarget, blocked: boolean) => AccountManageRowProps
  overlay: ReactNode
} {
  const t = useMobileTranslation()
  const canRemove = useRuntimeCapability(
    input.client,
    input.connected,
    MOBILE_ACCOUNT_REMOVE_RUNTIME_CAPABILITY
  )
  const [target, setTarget] = useState<AccountManageTarget | null>(null)
  const [renaming, setRenaming] = useState<AccountManageTarget | null>(null)
  const [removing, setRemoving] = useState<AccountManageTarget | null>(null)
  const available = input.client !== null && input.live

  const run = async (
    accountId: string,
    failedTitle: string,
    action: (client: RpcClient) => Promise<string | void>,
    doneMessage?: string
  ) => {
    const client = input.client
    if (!client) {
      return
    }
    input.onBusyAccountId(accountId)
    try {
      const warning = await action(client)
      await input.onChanged()
      if (warning) {
        // The host dropped the row but its sign-in files stayed; say where.
        input.onNotice({ title: doneMessage ?? failedTitle, message: warning })
      } else if (doneMessage) {
        input.onToast(doneMessage)
      }
    } catch (e) {
      triggerError()
      input.onNotice({ title: failedTitle, message: errorMessage(e) })
      // A failure can follow a saved change, so show what the host now has.
      await input.onChanged().catch(() => {})
    } finally {
      input.onBusyAccountId(null)
    }
  }

  const move = (current: AccountManageTarget, step: -1 | 1) => {
    const orderedIds = input.orderedIds(current.provider)
    const ids = movedAccountIds(orderedIds, orderedIds.indexOf(current.account.id), step)
    if (!ids) {
      return
    }
    void run(
      current.account.id,
      t('accounts.manage.orderFailed', 'Could not save account order'),
      (client) => saveProviderAccountOrder(client, current.provider, ids)
    )
  }

  const actionsFor = (current: AccountManageTarget): ActionSheetAction[] => {
    const orderedIds = input.orderedIds(current.provider)
    const index = orderedIds.indexOf(current.account.id)
    const actions: ActionSheetAction[] = [
      {
        id: 'rename',
        label: t('accounts.manage.rename', 'Rename'),
        icon: Pencil,
        closeBeforePress: true,
        onPress: () => setRenaming(current)
      }
    ]
    if (input.canSignIn) {
      actions.push({
        id: 'sign-in',
        label: t('accounts.manage.signInAgain', 'Sign in again'),
        icon: LogIn,
        closeBeforePress: true,
        onPress: () => input.onSignIn(current.provider, current.account.id)
      })
    }
    if (input.orderWritable && orderedIds.length > 1) {
      actions.push(
        {
          id: 'move-up',
          label: t('accounts.manage.moveUp', 'Move up'),
          icon: ArrowUp,
          group: 'order',
          disabled: index <= 0,
          onPress: () => move(current, -1)
        },
        {
          id: 'move-down',
          label: t('accounts.manage.moveDown', 'Move down'),
          icon: ArrowDown,
          group: 'order',
          disabled: index === -1 || index >= orderedIds.length - 1,
          onPress: () => move(current, 1)
        }
      )
    }
    if (canRemove) {
      actions.push({
        id: 'remove',
        label: t('accounts.manage.remove', 'Remove account'),
        icon: Trash2,
        destructive: true,
        closeBeforePress: true,
        onPress: () => setRemoving(current)
      })
    }
    return actions
  }

  const overlay = (
    <>
      <ActionSheetModal
        visible={target !== null}
        title={target ? getManagedAccountPrimaryLabel(target.account) : undefined}
        message={
          target && getManagedAccountPrimaryLabel(target.account) !== target.account.email
            ? target.account.email
            : undefined
        }
        groupDestructive
        actions={target ? actionsFor(target) : []}
        onClose={() => setTarget(null)}
      />
      <TextInputModal
        // Remount per account so the field opens on that account's name.
        key={renaming?.account.id ?? 'none'}
        visible={renaming !== null}
        title={t('accounts.manage.renameTitle', 'Rename account')}
        subtitle={renaming?.account.email}
        message={t('accounts.manage.renameHint', 'Leave empty to show the sign-in email.')}
        defaultValue={renaming?.account.displayName ?? ''}
        placeholder={renaming?.account.email}
        submitLabel={t('common.save', 'Save')}
        selectTextOnFocus
        allowEmpty
        onSubmit={(name) => {
          const current = renaming
          setRenaming(null)
          if (current) {
            void run(
              current.account.id,
              t('accounts.manage.renameFailed', 'Could not rename account'),
              (client) => renameManagedAccount(client, current.provider, current.account.id, name)
            )
          }
        }}
        onCancel={() => setRenaming(null)}
      />
      <ConfirmModal
        visible={removing !== null}
        title={t('accounts.manage.removeTitle', 'Remove {{account}}?', {
          account: removing ? getManagedAccountPrimaryLabel(removing.account) : ''
        })}
        message={
          removing?.provider === 'codex'
            ? t(
                'accounts.manage.removeCodexMessage',
                "Orca deletes this account's Codex folder on the computer, including its sign-in and MCP logins. This cannot be undone. If it is selected, the next Codex you start uses System default."
              )
            : t(
                'accounts.manage.removeClaudeMessage',
                "Orca deletes this account's own Claude folder and the sign-in saved in it on the computer. Your System default login and chat history shared with it stay. If it is selected, the next Claude you start uses System default."
              )
        }
        confirmLabel={t('common.remove', 'Remove')}
        destructive
        onConfirm={() => {
          const current = removing
          setRemoving(null)
          if (current) {
            void run(
              current.account.id,
              t('accounts.manage.removeFailed', 'Could not remove account'),
              (client) => removeManagedAccount(client, current.provider, current.account),
              t('accounts.manage.removed', 'Removed {{account}}', {
                account: getManagedAccountPrimaryLabel(current.account)
              })
            )
          }
        }}
        onCancel={() => setRemoving(null)}
      />
    </>
  )

  const open = (next: AccountManageTarget) => {
    if (available) {
      setTarget(next)
    }
  }
  return {
    available,
    open,
    rowProps: (row, blocked) =>
      blocked || !available
        ? {}
        : {
            onLongPress: () => open(row),
            accessibilityActions: [
              { name: 'manage', label: t('accounts.manage.actions', 'Account actions') }
            ],
            onAccessibilityAction: (event) => {
              if (event.nativeEvent.actionName === 'manage') {
                open(row)
              }
            }
          },
    overlay
  }
}
