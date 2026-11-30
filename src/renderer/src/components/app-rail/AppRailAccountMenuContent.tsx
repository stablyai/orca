import React, { useState } from 'react'
import { Loader2, LogIn, LogOut, Plus, Settings } from 'lucide-react'
import { useAppStore } from '@/store/index'
import { cn } from '@/lib/class-names'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useOptionalShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut
} from '@/components/ui/dropdown-menu'
import {
  MilestonesMenuItem,
  type HelpMenuController,
  type SetupMilestones
} from '@/components/sidebar/chrome/help-menu-controller'
import { refocusTriggerIfFocusLost } from './app-rail-menu-focus'
import type { AppRailAccount } from './AppRailAccountMenu'

export type AppRailAccountMenuContentProps = {
  account: AppRailAccount | null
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
  const canSignIn = useAppStore((s) => s.orcaProfileAuthStatus?.configured === true)
  const reconnect = useAppStore((s) => s.orcaProfileAuthStatus?.state === 'reconnect-required')
  const signingIn = useAppStore((s) => Boolean(s.orcaProfileSignInProgress))
  const settingsShortcut = useOptionalShortcutLabel('app.settings')
  const multiProfileUi = useAppStore((s) => s.orcaProfilesMultiProfileUi)

  return (
    <DropdownMenuContent
      side="right"
      align="end"
      sideOffset={8}
      className="w-52"
      onCloseAutoFocus={(event) => {
        // Why: Settings and Keyboard Shortcuts open the settings page, which focuses its search (or the deep-linked
        // pane). Radix refocuses the trigger in a timeout after closing, which could land after the page's own
        // focus; yielding lets the page keep it.
        if (
          useAppStore.getState().activeView === 'settings' &&
          viewAtOpenRef.current !== 'settings'
        ) {
          event.preventDefault()
        }
        // If nothing took focus a frame later, hand it back to the button: a deep link (Keyboard Shortcuts) turns
        // off the page's search autofocus and its pane takes none, and a click on blank space leaves the body.
        refocusTriggerIfFocusLost(triggerRef.current)
      }}
    >
      {account ? (
        <div className="flex min-w-0 items-center gap-2 px-1.5 py-1.5">
          <span
            aria-hidden
            className={cn(
              'flex shrink-0 items-center justify-center rounded-full bg-foreground/15 font-semibold text-foreground size-5 text-[10px]'
            )}
          >
            {account.initial}
          </span>
          <div className="min-w-0">
            <div className="truncate text-[13px] font-medium" title={account.name}>
              {account.name}
            </div>
            {account.email && account.email !== account.name ? (
              <div className="truncate text-[11px] text-muted-foreground" title={account.email}>
                {account.email}
              </div>
            ) : null}
          </div>
        </div>
      ) : canSignIn ? (
        <DropdownMenuItem
          disabled={signingIn}
          onSelect={() => void useAppStore.getState().connectCurrentOrcaProfile()}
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
        </DropdownMenuItem>
      ) : null}
      {account || canSignIn ? <DropdownMenuSeparator /> : null}
      {multiProfileUi ? <ProfileSwitcherMenuItems t={t} /> : null}
      {milestones ? <MilestonesMenuItem milestones={milestones} progress="badge" /> : null}
      <DropdownMenuItem
        onSelect={onOpenSettings}
        aria-current={settingsActive ? 'page' : undefined}
      >
        <Settings className="size-3.5" />
        {settingsLabel}
        {settingsShortcut ? <DropdownMenuShortcut>{settingsShortcut}</DropdownMenuShortcut> : null}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      {help.items}
      {account ? (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={onRequestSignOut}>
            <LogOut className="size-3.5" />
            {t('auto.components.settings.orcaAccount.signOut', 'Sign out')}
          </DropdownMenuItem>
        </>
      ) : null}
    </DropdownMenuContent>
  )
}

function ProfileSwitcherMenuItems({ t }: { t: Translate }): React.JSX.Element {
  const profiles = useAppStore((s) => s.orcaProfiles)
  const activeProfileId = useAppStore((s) => s.activeOrcaProfileId)
  const switching = useAppStore((s) => s.orcaProfileSwitching)
  const [creating, setCreating] = useState(false)
  const [switchingToId, setSwitchingToId] = useState<string | null>(null)

  const handleSwitch = (profileId: string): void => {
    if (profileId === activeProfileId || switching) {
      return
    }
    setSwitchingToId(profileId)
    void useAppStore
      .getState()
      .switchOrcaProfile(profileId)
      .finally(() => setSwitchingToId(null))
  }

  const handleCreate = (): void => {
    if (creating || switching) {
      return
    }
    setCreating(true)
    // No rename action exists yet; a numbered default at least keeps new profiles tellable
    // apart in this list, instead of every one reading "New Profile".
    const newProfileNamePattern = /^New Profile(?: (\d+))?$/
    const nextNumber =
      1 +
      profiles.reduce((max, profile) => {
        const match = newProfileNamePattern.exec(profile.name)
        if (!match) {
          return max
        }
        return Math.max(max, match[1] ? Number(match[1]) : 1)
      }, 0)
    const name = nextNumber > 1 ? `New Profile ${nextNumber}` : 'New Profile'
    void (async () => {
      const created = await useAppStore.getState().createLocalOrcaProfile(name)
      setCreating(false)
      if (created && created.id !== activeProfileId) {
        handleSwitch(created.id)
      }
    })()
  }

  return (
    <>
      <DropdownMenuRadioGroup value={activeProfileId ?? undefined} onValueChange={handleSwitch}>
        {profiles.map((profile) => (
          <DropdownMenuRadioItem key={profile.id} value={profile.id} disabled={switching}>
            <span
              aria-hidden
              className="flex size-3.5 shrink-0 items-center justify-center rounded-full bg-foreground/15 text-[9px] font-semibold text-foreground"
            >
              {profile.avatar.initials}
            </span>
            <span className="truncate">{profile.name}</span>
            {switchingToId === profile.id ? (
              <Loader2
                className="ml-auto size-3.5 shrink-0 animate-spin"
                aria-label={t('appRail.profiles.switching', 'Switching…')}
              />
            ) : null}
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
      <DropdownMenuItem disabled={creating || switching} onSelect={handleCreate}>
        {creating ? <Loader2 className="size-3.5 animate-spin" /> : <Plus className="size-3.5" />}
        {t('appRail.profiles.new', 'New profile')}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
    </>
  )
}
