import React from 'react'
import {
  CircleHelp,
  Globe,
  Loader2,
  LogIn,
  LogOut,
  MessageSquareText,
  Settings
} from 'lucide-react'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useTranslate } from '@/i18n/use-translate'
import { useOptionalShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import type {
  HelpMenuController,
  SetupMilestones
} from '@/components/sidebar/chrome/help-menu-controller'
import {
  HelpExternalMenuItems,
  HelpMenuItems,
  MilestonesMenuItemContent
} from '@/components/sidebar/chrome/HelpMenuItems'
import { cancelOrcaSignIn } from '@/components/orca-profiles/OrcaSignInProgress'
import { OrcaAccountAvatar } from '@/components/orca-profiles/OrcaAccountAvatar'
import { refocusTriggerIfFocusLost } from './app-rail-menu-focus'
import type { AppRailAccount } from './AppRailAccountMenu'

const ACCOUNT_ACTION_ROW_CLASS = 'min-h-8'

export type AppRailAccountMenuContentProps = {
  account: AppRailAccount | null
  avatarSrc: string | null
  help: HelpMenuController
  milestones: SetupMilestones | null
  settingsActive: boolean
  settingsLabel: string
  onOpenSettings: () => void
  onRequestSignOut: () => void
  triggerRef: React.RefObject<HTMLButtonElement | null>
  viewAtOpenRef: React.RefObject<string | null>
}

export function AppRailAccountMenuContent({
  account,
  avatarSrc,
  help,
  milestones,
  settingsActive,
  settingsLabel,
  onOpenSettings,
  onRequestSignOut,
  triggerRef,
  viewAtOpenRef
}: AppRailAccountMenuContentProps): React.JSX.Element {
  const t = useTranslate()
  const canSignIn = useAppStoreKey(
    'orcaProfileAuthStatus',
    (orcaProfileAuthStatus) => orcaProfileAuthStatus?.configured === true
  )
  const reconnect = useAppStoreKey(
    'orcaProfileAuthStatus',
    (orcaProfileAuthStatus) => orcaProfileAuthStatus?.state === 'reconnect-required'
  )
  const signingIn = useAppStoreKey('orcaProfileSignInProgress', (orcaProfileSignInProgress) =>
    Boolean(orcaProfileSignInProgress)
  )
  const canCancelSignIn = useAppStoreKey('orcaProfileSignInProgress', (orcaProfileSignInProgress) =>
    Boolean(orcaProfileSignInProgress?.link)
  )
  const settingsShortcut = useOptionalShortcutLabel('app.settings')
  // Orca Account is a desktop-only Settings section; keep the identity row static on paired Web.
  const canOpenOrcaAccount = !isWebClientLocation()

  const openOrcaAccount = (): void => {
    appStoreActions.openSettingsTarget({ pane: 'orca-account', repoId: null })
    onOpenSettings()
  }

  const identityContent = account ? (
    <>
      <span aria-hidden className="flex size-3.5 shrink-0 items-center justify-center">
        <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-foreground/15 text-[10px] font-semibold text-foreground">
          <OrcaAccountAvatar src={avatarSrc}>{account.initial}</OrcaAccountAvatar>
        </span>
      </span>
      <div className="min-w-0 py-0.5">
        <div className="truncate text-[13px] font-medium" title={account.name}>
          {account.name}
        </div>
        {account.email && account.email !== account.name ? (
          <div className="truncate text-[11px] text-muted-foreground" title={account.email}>
            {account.email}
          </div>
        ) : null}
      </div>
    </>
  ) : null

  return (
    <DropdownMenuContent
      side="right"
      align="end"
      sideOffset={8}
      className={canCancelSignIn ? 'w-max min-w-52' : 'w-52'}
      onCloseAutoFocus={(event) => {
        // Why: Settings, Orca Account and Keyboard Shortcuts open the settings page, which focuses its search (or
        // the deep-linked pane). Radix refocuses the trigger in a timeout after closing, which could land after the page's own
        // focus; yielding lets the page keep it.
        if (
          useAppStore.getState().activeView === 'settings' &&
          viewAtOpenRef.current !== 'settings'
        ) {
          event.preventDefault()
        }
        // If nothing took focus a frame later, hand it back to the button: a deep link turns off the page's
        // search autofocus and its pane may take none, and a click on blank space leaves the body.
        refocusTriggerIfFocusLost(triggerRef.current)
      }}
    >
      {account ? (
        canOpenOrcaAccount ? (
          <DropdownMenuItem onSelect={openOrcaAccount}>{identityContent}</DropdownMenuItem>
        ) : (
          <div className="flex min-w-0 items-center gap-2 px-2.5 py-[5px]">{identityContent}</div>
        )
      ) : canSignIn ? (
        <DropdownMenuItem
          disabled={signingIn && !canCancelSignIn}
          onSelect={() => {
            if (canCancelSignIn) {
              cancelOrcaSignIn()
            } else {
              void useAppStore.getState().connectCurrentOrcaProfile()
            }
          }}
        >
          {signingIn ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <LogIn className="size-3.5" />
          )}
          {signingIn
            ? t('auto.components.OrcaSignInProgress.signingIn', 'Signing in…')
            : reconnect
              ? t('auto.components.settings.orcaAccount.signInAgain', 'Sign in again')
              : t('appRail.signIn', 'Sign in')}
          {canCancelSignIn ? (
            <span className="ml-auto text-2xs text-muted-foreground">
              {t('auto.components.OrcaSignInProgress.cancel', 'Cancel')}
            </span>
          ) : null}
        </DropdownMenuItem>
      ) : null}
      {milestones ? <MilestonesMenuItemContent milestones={milestones} progress="badge" /> : null}
      <DropdownMenuItem
        className={ACCOUNT_ACTION_ROW_CLASS}
        onSelect={onOpenSettings}
        aria-current={settingsActive ? 'page' : undefined}
      >
        <Settings className="size-3.5" />
        {settingsLabel}
        {settingsShortcut ? <DropdownMenuShortcut>{settingsShortcut}</DropdownMenuShortcut> : null}
      </DropdownMenuItem>
      {isWebClientLocation() ? null : (
        <DropdownMenuItem
          className={ACCOUNT_ACTION_ROW_CLASS}
          onSelect={help.itemProps.onOpenFeedback}
        >
          <MessageSquareText className="size-3.5" />
          {t('auto.components.sidebar.SidebarSettingsHelpMenu.4cf5b868d7', 'Send Feedback')}
        </DropdownMenuItem>
      )}
      <DropdownMenuSub>
        <DropdownMenuSubTrigger className={ACCOUNT_ACTION_ROW_CLASS}>
          <CircleHelp className="size-3.5" />
          {t('auto.components.sidebar.SidebarSettingsHelpMenu.2991a0106c', 'Help')}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent scrollable className="min-w-44 whitespace-nowrap">
          <HelpMenuItems {...help.itemProps} />
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      <DropdownMenuSub>
        <DropdownMenuSubTrigger className={ACCOUNT_ACTION_ROW_CLASS}>
          <Globe className="size-3.5" />
          {t('appRail.resources', 'Resources')}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent scrollable className="min-w-44 whitespace-nowrap">
          <HelpExternalMenuItems />
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      {account ? (
        <DropdownMenuItem className={ACCOUNT_ACTION_ROW_CLASS} onSelect={onRequestSignOut}>
          <LogOut className="size-3.5" />
          {t('auto.components.settings.orcaAccount.signOut', 'Sign out')}
        </DropdownMenuItem>
      ) : null}
    </DropdownMenuContent>
  )
}
