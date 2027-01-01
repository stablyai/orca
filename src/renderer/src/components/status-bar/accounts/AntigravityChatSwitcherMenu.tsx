import React, { useCallback, useMemo, useState, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useAppStoreKey, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { wslHostDistroForTarget } from '@/runtime/provider-accounts/ownership/wsl-host-account-owner'
import {
  readObservedOwnerPausedAccounts,
  observedOwnerPauseChanged
} from '@/runtime/provider-accounts/observations/owner-accounts-stream'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { isAutomaticSwitchingOn } from '#shared/settings/automatic-account-switching'
import { useTranslate } from '@/i18n/use-translate'
import { selectAntigravityAccount } from '@/runtime/provider-accounts/sign-in/runtime-antigravity-accounts-client'
import { useAgyAccountList } from '@/runtime/provider-accounts/sign-in/agy-account-list-store'
import {
  handleRunningAntigravityTerminalsAfterSelect,
  readAntigravityRunningSessionsPolicy
} from '@/lib/provider-accounts/antigravity-account-switch-sessions'
import {
  announceAntigravityAccountSwitch,
  announceAntigravityAccountSwitchFailure
} from '@/lib/provider-accounts/antigravity-account-switch-toasts'
import { openAntigravitySignInSettings } from '@/components/provider-accounts/open-antigravity-sign-in-settings'
import type {
  AntigravityAccountState,
  AntigravityAccountTarget
} from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import { antigravityCliLogin } from '#shared/agent-accounts/antigravity/antigravity-cli-login'
import { cliLoginLabel } from '#shared/agent-accounts/cli-login-label'
import { getOptionalEmailAccountPrimaryLabel } from '../../../../../shared/agent-accounts/managed-account-display-names'
import { useStatusBarMenuFocusHandoff } from '../usage/status-bar-menu-handoff'
import { AccountSwitchRowItem } from './AccountSwitchRowItem'
import { keepPressOnItem } from './keep-press-on-item'
import { providerChatAccountControl, type ChatAccountAction } from './ProviderAccountChatButton'

// Chats run on the host itself, never in a WSL distro.
const HOST: AntigravityAccountTarget = { runtime: 'host' }

/** Selects `accountId` for a chat once it may still move: the new rows, null when it may not, or
 *  undefined when the select failed (its toast says why). */
async function selectChatAccount(
  owner: ChatAccountAction['target'],
  chatAction: ChatAccountAction,
  previous: AntigravityAccountState | null,
  accountId: string | null,
  t: ReturnType<typeof useTranslate>
): Promise<AntigravityAccountState | null | undefined> {
  try {
    if (!(await chatAction.canSwitch())) {
      toast.error(
        t(
          'components.native-chat.usageLimitActions.accountUnavailable',
          'This chat cannot move to another account. Hand it off to another agent instead.'
        )
      )
      return null
    }
    const next = await selectAntigravityAccount(
      owner,
      HOST,
      accountId,
      readAntigravityRunningSessionsPolicy()
    )
    if (
      handleRunningAntigravityTerminalsAfterSelect({
        owner,
        target: HOST,
        previous,
        next,
        accountId
      }) !== 'handled'
    ) {
      announceAntigravityAccountSwitch(next, accountId)
    }
    return next
  } catch (cause) {
    console.error('Failed to switch the Antigravity account from the chat:', cause)
    announceAntigravityAccountSwitchFailure(cause)
    return undefined
  }
}

/** A usage-limited Antigravity chat's switcher: the chat host's saved accounts; a pick moves the
 *  chat at its next message. Remount it (key) when the chat's host changes. */
export function AntigravityChatSwitcherMenu({
  chatAction
}: {
  chatAction: ChatAccountAction
}): React.JSX.Element | null {
  const t = useTranslate()
  const [owner] = useState(chatAction.target)
  const distro = useAppStoreKey('runtimeEnvironments', (environments) =>
    wslHostDistroForTarget(owner, environments)
  )
  const environmentId = owner.kind === 'environment' && !distro ? owner.environmentId : null
  const subscribe = useCallback(
    (listener: () => void) =>
      environmentId
        ? observedOwnerPauseChanged.on(listener, toRuntimeExecutionHostId(environmentId))
        : () => {},
    [environmentId]
  )
  const read = useCallback(
    () => (environmentId ? readObservedOwnerPausedAccounts(environmentId)?.antigravity : undefined),
    [environmentId]
  )
  const remotePaused = useSyncExternalStore(subscribe, read, read)
  const localPaused = useAppStoreKeyWhen(
    owner.kind === 'local',
    'settings',
    (settings) =>
      isAutomaticSwitchingOn(settings, 'antigravity')
        ? settings?.pausedAccounts?.antigravity
        : undefined,
    undefined
  )
  const paused = useMemo(
    () => (localPaused ? new Set(localPaused) : remotePaused),
    [localPaused, remotePaused]
  )
  const [open, setOpen] = useState(false)
  const [switching, setSwitching] = useState(false)
  const focusHandoff = useStatusBarMenuFocusHandoff()
  const { state, activeAccountId, selectedAccountId, refresh, apply, captureSequence } =
    useAgyAccountList(owner, HOST, { follow: true })

  const select = async (accountId: string | null): Promise<void> => {
    if (switching) {
      return
    }
    setSwitching(true)
    const startedAt = captureSequence()
    const next = await selectChatAccount(owner, chatAction, state, accountId, t)
    if (next) {
      apply(next, startedAt)
    }
    setSwitching(false)
    if (next === undefined) {
      void refresh({ fresh: true, quiet: true })
    }
  }

  const accounts = state?.accounts ?? []
  const cli = antigravityCliLogin(state)
  const control = providerChatAccountControl(
    'antigravity',
    chatAction,
    state !== null,
    accounts.length + (accounts.length && cli ? 1 : 0),
    switching
  )
  if (!control || control.add) {
    return control?.button ?? null
  }
  // With private logins the active one can be a saved account's while the computer's login is chosen.
  const current = state?.signedOutAccountIds
    ? selectedAccountId
    : (selectedAccountId ?? activeAccountId)
  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) {
          focusHandoff.reset()
          // Another surface may have switched or saved an account since this chat last looked.
          void refresh({ fresh: true, quiet: true })
        }
      }}
      modal={false}
    >
      <DropdownMenuTrigger asChild>{control.button}</DropdownMenuTrigger>
      <DropdownMenuContent
        ref={keepPressOnItem}
        side="top"
        align="start"
        sideOffset={8}
        className="w-72 max-w-[calc(100vw-1rem)]"
        onPointerDownOutside={focusHandoff.onPointerDownOutside}
        onCloseAutoFocus={focusHandoff.onCloseAutoFocus}
      >
        <DropdownMenuLabel>
          {t('auto.components.status.bar.AccountSwitchList.accounts', 'Accounts')}
        </DropdownMenuLabel>
        <div className="max-h-[min(300px,40vh)] overflow-y-auto pb-1 scrollbar-sleek">
          {cli ? (
            <AccountSwitchRowItem
              label={cliLoginLabel('antigravity', t)}
              active={cli.active}
              disabled={switching}
              onSelect={(event) => {
                event.preventDefault()
                void select(null)
              }}
            />
          ) : null}
          {accounts.map((account) => {
            const active = account.id === current
            const label = getOptionalEmailAccountPrimaryLabel(
              account,
              t('accounts.antigravity.saved', 'Saved Google account')
            )
            const detail = account.email && label !== account.email ? account.email : undefined
            return (
              <AccountSwitchRowItem
                key={account.id}
                label={label}
                detail={detail}
                active={active}
                paused={HOST.runtime === 'host' && account.id !== null && paused?.has(account.id)}
                disabled={switching}
                onSelect={(event) => {
                  event.preventDefault()
                  void select(account.id)
                }}
              />
            )
          })}
        </div>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => openAntigravitySignInSettings(owner)}>
          {t('auto.components.status.bar.StatusBar.75ded02687', 'Manage Accounts…')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
